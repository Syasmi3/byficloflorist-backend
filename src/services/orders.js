import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { query, withTx } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { orderWindow, wibNow } from '../utils/time.js'
import { getSettings, listAddOns, listZones, matchZone } from './settings.js'
import { actorLabel, bell, emailFromTemplate, logStatus, notifyAdmins, notifyStockAlerts, STATUS_LABEL } from './notify.js'
import { alertCopy, lockAddOn, lockInventory, lockProduct, outOfStock, relockOrder, releaseOrders } from './stock.js'
import { buildReceipt } from './receipt.js'
import { rupiah } from './templates.js'

export const OPEN_STATUSES = ['pending_payment', 'rejected']
export const HELD_STATUSES = ['pending_payment', 'awaiting_verification', 'rejected'] // kode unik dianggap terpakai
export const PAID_STATUSES = ['processing', 'shipped', 'completed']

export const REJECT_REASONS = {
  amount_mismatch: 'Nominal tidak sesuai',
  unreadable: 'Bukti buram / tidak terbaca',
  wrong_account: 'Rekening tujuan salah',
  invalid: 'Bukti tidak valid',
  other: 'Lainnya',
}

const STEPS = [
  { key: 'created', label: 'Pesanan Dibuat' },
  { key: 'verification', label: 'Menunggu Verifikasi' },
  { key: 'processing', label: 'Diproses' },
  { key: 'shipping', label: 'Dalam Pengiriman' },
  { key: 'done', label: 'Selesai' },
]
const STEP_OF = { pending_payment: 1, rejected: 2, awaiting_verification: 2, processing: 3, shipped: 4, completed: 5, expired: 1, cancelled: 1 }

export function progressOf(status) {
  const step = STEP_OF[status]
  return {
    step, total: STEPS.length, failed: ['expired', 'cancelled', 'rejected'].includes(status),
    steps: STEPS.map((s, i) => ({ ...s, done: i + 1 < step || (status === 'completed' && i + 1 === step), current: i + 1 === step })),
  }
}

/* ====================================================== sapuan berkala */

let lastSweep = 0
// Dipanggil "malas" saat pesanan dibaca/dibuat (Vercel tidak punya proses yang berjalan terus):
// 1) pesanan lewat batas bayar -> kedaluwarsa + stok kembali, 2) pengingat bayar 2 jam sebelum batas.
export async function sweepOrders({ force = false } = {}) {
  if (!force && Date.now() - lastSweep < 10_000) return []
  lastSweep = Date.now()
  const settings = await getSettings()

  const expired = await withTx(async (db) => {
    const { rows } = await db.query(
      `UPDATE orders SET status = 'expired', updated_at = now()
        WHERE status IN ('pending_payment','rejected') AND payment_deadline < now()
        RETURNING id, user_id, order_number, recipient_name, total`)
    if (!rows.length) return []
    await releaseOrders(db, rows.map((r) => r.id))
    for (const o of rows) {
      await logStatus(db, o, 'expired', `Batas bayar ${settings.payment_deadline_hours} jam terlewati. Stok dikembalikan ke inventaris`, null)
      await bell(db, o.user_id, o.id, 'Pesanan kedaluwarsa', `Pesanan ${o.order_number} kedaluwarsa karena pembayaran belum diterima. Stok dikembalikan.`)
      await notifyAdmins(db, o.id, 'Pesanan kedaluwarsa', `${o.order_number} · ${o.recipient_name} · stok dikembalikan ke inventaris`, 'order')
    }
    return rows
  })
  for (const o of expired) await emailFromTemplate(o, 'expired')

  const reminders = await query(
    `UPDATE orders SET reminder_sent_at = now()
      WHERE status IN ('pending_payment','rejected') AND reminder_sent_at IS NULL
        AND payment_deadline > now() AND payment_deadline <= now() + interval '2 hours'
      RETURNING id, user_id, order_number, payment_deadline`)
  for (const o of reminders.rows) {
    const mins = Math.max(1, Math.round((new Date(o.payment_deadline) - Date.now()) / 60000))
    const left = mins >= 60 ? `${Math.floor(mins / 60)} jam ${mins % 60} menit` : `${mins} menit`
    await bell({ query }, o.user_id, o.id, 'Segera selesaikan pembayaran', `Pesanan ${o.order_number} akan kedaluwarsa dalam ${left}.`)
  }
  return expired
}

/* ============================================================ pemetaan */

const toItem = (i) => ({
  type: i.item_type, id: i.ref_id, name: i.name, price: i.price, qty: i.qty, subtotal: i.price * i.qty,
  variantKey: i.variant_key, variantLabel: i.variant_label, color: i.color, image: i.image,
})

const fullAddress = (o) => [o.address, o.district_city, o.postal_code].filter(Boolean).join(', ')

export function toSummary(o, items) {
  const main = items.filter((i) => i.item_type !== 'addon')
  const addOns = items.filter((i) => i.item_type === 'addon')
  return {
    subtotal: main.reduce((s, i) => s + i.price * i.qty, 0),
    addOns: addOns.map((i) => ({ name: i.name, price: i.price, qty: i.qty })),
    addOnsTotal: o.addons_total,
    assemblyFee: o.assembly_fee,
    shipping: { fee: o.shipping_fee, zoneName: o.zone_name, area: o.shipping_area },
    uniqueCode: o.unique_code,
    total: o.total,
  }
}

// Kartu ringkas untuk "Track Your Order" dan daftar pesanan.
export function toOrderCard(o, items = []) {
  const main = items.filter((i) => i.item_type !== 'addon')
  const first = main[0] ?? items[0]
  return {
    id: o.id, orderNumber: o.order_number, status: o.status, statusLabel: STATUS_LABEL[o.status], progress: progressOf(o.status),
    firstItem: first ? { name: first.name, image: first.image, variantLabel: first.variant_label } : null,
    itemCount: main.reduce((s, i) => s + i.qty, 0),
    recipientName: o.recipient_name, deliveryDate: o.delivery_date, deliverySlot: o.delivery_slot,
    total: o.total, paymentDeadline: OPEN_STATUSES.includes(o.status) ? o.payment_deadline : null,
    receiptAvailable: Boolean(o.receipt_issued_at), createdAt: o.created_at,
  }
}

export function toOrder(o, { items = [], logs = [], payment = null, settings = null, customer = null } = {}) {
  const open = OPEN_STATUSES.includes(o.status)
  return {
    ...toOrderCard(o, items),
    items: items.map(toItem),
    summary: toSummary(o, items),
    delivery: { method: o.delivery_method, date: o.delivery_date, slot: o.delivery_slot, zoneName: o.zone_name, area: o.shipping_area },
    recipient: {
      name: o.recipient_name, phone: o.recipient_phone, address: o.address, districtCity: o.district_city,
      postalCode: o.postal_code, landmark: o.landmark, fullAddress: fullAddress(o),
    },
    cardMessage: o.card_message, note: o.note, courierNote: o.courier_note,
    shippedAt: o.shipped_at, completedAt: o.completed_at, paidAt: o.paid_at,
    payment: payment && {
      status: payment.status, senderName: payment.sender_name, transferDate: payment.transfer_date, uploadedAt: payment.created_at,
      rejectCode: payment.reject_code, rejectReason: payment.reject_code ? REJECT_REASONS[payment.reject_code] : null, rejectNote: payment.reject_reason,
      file: { name: payment.original_name, mime: payment.mime, sizeBytes: payment.size },
    },
    paymentInstructions: open && settings
      ? { bankName: settings.bank_name, accountNumber: settings.bca_account_number, accountName: settings.bca_account_name, amount: o.total, deadline: o.payment_deadline }
      : null,
    timeline: logs.map((l) => ({ status: l.status, statusLabel: STATUS_LABEL[l.status] ?? l.status, note: l.note, actor: l.actor_label, at: l.created_at })),
    ...(customer && { customer: { name: customer.name, email: customer.email, phone: o.recipient_phone } }),
  }
}

export async function hydrateOrder(row, { admin = false } = {}) {
  const [items, logs, pay, settings] = await Promise.all([
    query('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id', [row.id]),
    query('SELECT status, note, actor_label, created_at FROM order_status_logs WHERE order_id = $1 ORDER BY id', [row.id]),
    query(`SELECT p.status, p.reject_reason, p.reject_code, p.sender_name, p.transfer_date, p.original_name, p.created_at, f.mime, f.size
             FROM payments p JOIN files f ON f.id = p.file_id WHERE p.order_id = $1 ORDER BY p.created_at DESC LIMIT 1`, [row.id]),
    getSettings(),
  ])
  let customer = null
  if (admin) customer = (await query('SELECT email, name FROM users WHERE id = $1', [row.user_id])).rows[0]
  return toOrder(row, { items: items.rows, logs: logs.rows, payment: pay.rows[0] ?? null, settings, customer })
}

/* ======================================================= pembuatan */

// Rahasia terpisah supaya token kode unik tidak bisa dipakai sebagai token login.
const QUOTE_SECRET = `${env.jwtSecret}:quote`
const quoteToken = (userId, code) => jwt.sign({ uid: userId, code }, QUOTE_SECRET, { expiresIn: '20m' })
function readQuoteToken(token, userId) {
  if (!token) return null
  try {
    const p = jwt.verify(token, QUOTE_SECRET)
    return p.uid === userId ? p.code : null
  } catch { return null }
}

async function pickUniqueCode(db, settings, preferred) {
  if (!settings.unique_code_enabled) return 0
  const { rows } = await db.query('SELECT unique_code FROM orders WHERE status = ANY($1::text[])', [HELD_STATUSES])
  const used = new Set(rows.map((r) => r.unique_code))
  const { unique_code_min: min, unique_code_max: max } = settings
  if (preferred && preferred >= min && preferred <= max && !used.has(preferred)) return preferred
  for (let i = 0; i < 80; i++) {
    const c = min + Math.floor(Math.random() * (max - min + 1))
    if (!used.has(c)) return c
  }
  return min + Math.floor(Math.random() * (max - min + 1))
}

async function nextOrderNumber(db) {
  const { date } = wibNow()
  const { rows } = await db.query(
    `INSERT INTO order_counters (day, n) VALUES ($1, 1) ON CONFLICT (day) DO UPDATE SET n = order_counters.n + 1 RETURNING n`, [date])
  return `BF-${date.replaceAll('-', '')}${String(rows[0].n).padStart(4, '0')}`
}

const validationError = (field, message, code = 'VALIDATION_ERROR', status = 400) =>
  new AppError(message, status, { code, errors: [{ field, message }] })

// Pembacaan tanpa mengunci: harga & ketersediaan terkini (untuk keranjang, pratinjau checkout).
export async function peekProduct(db, { productId, variantKey, qty }) {
  const p = (await db.query('SELECT * FROM products WHERE id = $1', [productId])).rows[0]
  if (!p || !p.active) return { error: 'PRODUCT_NOT_FOUND' }
  const variants = (await db.query('SELECT * FROM product_variants WHERE product_id = $1 ORDER BY sort_order, id', [productId])).rows
  if (variants.length) {
    const v = variants.find((x) => x.key === variantKey)
    if (!v) return { error: 'VARIANT_REQUIRED', product: p, variants }
    return { product: p, price: v.price, variantKey: v.key, variantLabel: v.label, stock: v.stock, available: v.stock >= qty, variants }
  }
  return { product: p, price: p.price, variantKey: null, variantLabel: null, stock: p.stock, available: p.stock >= qty, variants: [] }
}

async function resolveRecipient(db, userId, input) {
  if (input.addressId) {
    const a = (await db.query('SELECT * FROM addresses WHERE id = $1 AND user_id = $2', [input.addressId, userId])).rows[0]
    if (!a) throw validationError('addressId', 'Alamat tidak ditemukan.', 'ADDRESS_NOT_FOUND', 404)
    return { name: a.recipient_name, phone: a.phone, street: a.street, districtCity: a.district_city, postalCode: a.postal_code, landmark: a.landmark }
  }
  return {
    name: input.recipientName, phone: input.recipientPhone, street: input.address ?? '', districtCity: input.districtCity ?? '',
    postalCode: input.postalCode ?? '', landmark: input.landmark ?? '',
  }
}

async function resolveShipping(db, input, rcp) {
  if (input.deliveryMethod === 'pickup') return { fee: 0, zone: null }
  const zones = await listZones({ onlyActive: true })
  const zone = input.zoneId
    ? zones.find((z) => z.id === input.zoneId)
    : matchZone(rcp.districtCity, zones) ?? matchZone(`${rcp.street} ${rcp.districtCity}`, zones)
  if (!zone) throw validationError('districtCity', 'Area pengiriman belum terjangkau. Periksa kecamatan/kota atau hubungi admin.', 'AREA_NOT_SERVED', 422)
  return { fee: zone.fee, zone }
}

function checkSchedule(input, settings) {
  const win = orderWindow(settings.cutoff_hour)
  if (input.deliveryDate < win.minDate || input.deliveryDate > win.maxDate) {
    const message = win.afterCutoff
      ? `Pesanan masuk setelah ${String(settings.cutoff_hour).padStart(2, '0')}.00 WIB dijadwalkan untuk hari berikutnya (mulai ${win.minDate}).`
      : `Pilih tanggal kirim antara ${win.minDate} dan ${win.maxDate}.`
    throw validationError('deliveryDate', message, 'INVALID_DELIVERY_DATE')
  }
  const slots = settings.delivery_slots
  if (input.deliveryMethod === 'delivery' && !input.deliverySlot) throw validationError('deliverySlot', 'Pilih jam kirim.')
  if (input.deliverySlot) {
    if (!slots.includes(input.deliverySlot)) throw validationError('deliverySlot', 'Jam kirim tidak tersedia.')
    const m = input.deliverySlot.match(/(\d{1,2}):(\d{2})/)
    const now = wibNow()
    if (m && input.deliveryDate === now.date && now.hour * 60 + now.minute >= Number(m[1]) * 60 + Number(m[2])) {
      throw validationError('deliverySlot', `Jam kirim ${input.deliverySlot} sudah lewat. Pilih jam lain atau tanggal berikutnya.`, 'SLOT_PASSED')
    }
  }
}

/**
 * Menyusun pesanan: baris produk/desain/tambahan + biaya. lock=true -> stok dikunci (dalam transaksi);
 * lock=false -> hanya membaca (pratinjau).
 */
async function plan(db, user, input, settings, { lock, alerts = [] }) {
  const lines = []
  const issues = []

  let wanted = input.items.map((i) => ({ ...i, color: i.color ?? '' }))
  let cartIds = []
  if (input.fromCart) {
    const { rows } = await db.query('SELECT * FROM cart_items WHERE user_id = $1 ORDER BY created_at', [user.id])
    for (const c of rows) {
      const peek = await peekProduct(db, { productId: c.product_id, variantKey: c.variant_key || null, qty: c.qty })
      if (peek.error || !peek.available) { issues.push({ productId: c.product_id, message: 'Stok belum tersedia' }); continue }
      wanted.push({ productId: c.product_id, variantKey: c.variant_key || null, color: c.color, qty: c.qty })
      cartIds.push(c.id)
    }
  }

  // gabungkan baris identik agar penguncian stok tepat
  const merged = new Map()
  for (const w of wanted) {
    const k = `${w.productId}|${w.variantKey ?? ''}|${(w.color ?? '').toLowerCase()}`
    const cur = merged.get(k)
    merged.set(k, cur ? { ...cur, qty: cur.qty + w.qty } : { ...w })
  }
  for (const w of [...merged.values()].sort((a, b) => `${a.productId}${a.variantKey}`.localeCompare(`${b.productId}${b.variantKey}`))) {
    if (lock) {
      const r = await lockProduct(db, w, alerts)
      lines.push({ type: 'product', ref: w.productId, ...r, color: w.color || null, qty: w.qty })
    } else {
      const r = await peekProduct(db, w)
      if (r.error) throw validationError('items', r.error === 'VARIANT_REQUIRED' ? 'Pilih ukuran produk.' : 'Produk tidak ditemukan atau tidak tersedia.', r.error, 400)
      if (!r.available) issues.push({ productId: w.productId, variantKey: w.variantKey, message: `Stok ${r.product.name} tidak mencukupi` })
      lines.push({ type: 'product', ref: w.productId, name: r.product.name, price: r.price, variantKey: r.variantKey, variantLabel: r.variantLabel, color: w.color || null, image: r.product.image, qty: w.qty })
    }
    const p = lines[lines.length - 1]
    // validasi warna (bila produk punya pilihan warna)
    if (p.color) {
      const colors = (await db.query('SELECT color FROM products WHERE id = $1', [p.ref])).rows[0]?.color ?? []
      if (colors.length && !colors.map((c) => c.toLowerCase()).includes(p.color.toLowerCase())) {
        throw validationError('items', `Warna ${p.color} tidak tersedia untuk ${p.name}.`, 'COLOR_NOT_AVAILABLE')
      }
    }
  }

  let hasDesign = false
  if (input.designId) {
    const d = (await db.query('SELECT items FROM bouquet_designs WHERE id = $1 AND user_id = $2', [input.designId, user.id])).rows[0]
    if (!d) throw validationError('designId', 'Desain buket tidak ditemukan.', 'DESIGN_NOT_FOUND', 404)
    hasDesign = true
    const itemQty = new Map()
    for (const it of d.items) itemQty.set(it.itemId, (itemQty.get(it.itemId) ?? 0) + it.qty)
    for (const [id, qty] of [...itemQty].sort(([a], [b]) => a.localeCompare(b))) {
      if (lock) {
        const r = await lockInventory(db, { itemId: id, qty }, alerts)
        lines.push({ type: 'inventory', ref: id, name: r.name, price: r.price, image: r.image, qty })
      } else {
        const r = (await db.query('SELECT * FROM inventory_items WHERE id = $1', [id])).rows[0]
        if (!r || !r.active || r.stock < qty) issues.push({ itemId: id, message: `Stok ${r?.name ?? 'item desain'} tidak mencukupi` })
        lines.push({ type: 'inventory', ref: id, name: r?.name ?? 'Item tidak tersedia', price: r?.price ?? 0, image: r?.image ?? null, qty })
      }
    }
  }

  for (const a of [...new Map(input.addOns.map((x) => [x.id, x])).values()].sort((x, y) => x.id - y.id)) {
    if (lock) {
      const r = await lockAddOn(db, { addOnId: a.id, qty: a.qty })
      lines.push({ type: 'addon', ref: String(a.id), name: r.name, price: r.price, image: r.image, qty: a.qty })
    } else {
      const r = (await db.query('SELECT * FROM add_ons WHERE id = $1 AND active', [a.id])).rows[0]
      if (!r) throw validationError('addOns', 'Tambahan tidak ditemukan.', 'ADDON_NOT_FOUND', 404)
      if (r.stock !== null && r.stock < a.qty) issues.push({ addOnId: a.id, message: `Stok ${r.name} tidak mencukupi` })
      lines.push({ type: 'addon', ref: String(a.id), name: r.name, price: r.price, image: r.image, qty: a.qty })
    }
  }

  if (!lines.some((l) => l.type !== 'addon')) {
    throw validationError('items', input.fromCart ? 'Keranjangmu kosong atau stoknya belum tersedia.' : 'Pesananmu masih kosong.')
  }

  const subtotal = lines.filter((l) => l.type !== 'addon').reduce((s, l) => s + l.price * l.qty, 0)
  const addonsTotal = lines.filter((l) => l.type === 'addon').reduce((s, l) => s + l.price * l.qty, 0)
  const assemblyFee = hasDesign && settings.assembly_fee_enabled ? settings.assembly_fee : 0
  return { lines, subtotal, addonsTotal, assemblyFee, cartIds, issues }
}

// Pratinjau "Ringkasan Pembayaran" di halaman checkout. Kode unik dicadangkan lewat quoteToken
// supaya angkanya sama dengan yang muncul di halaman pembayaran.
export async function previewOrder(user, input) {
  const settings = await getSettings()
  const db = { query }
  const rcp = await resolveRecipient(db, user.id, { ...input, recipientName: input.recipientName ?? 'x', recipientPhone: input.recipientPhone ?? 'x' })
  const p = await plan(db, user, input, settings, { lock: false })
  // Alamat belum diisi saat pratinjau awal -> ongkir "pending", bukan error.
  let ship
  let shippingStatus = 'ok'
  try {
    ship = await resolveShipping(db, input, rcp)
  } catch (err) {
    if (err.code !== 'AREA_NOT_SERVED') throw err
    ship = { fee: 0, zone: null }
    shippingStatus = rcp.districtCity || input.zoneId ? 'not_served' : 'pending'
  }
  const code = await pickUniqueCode(db, settings, readQuoteToken(input.quoteToken, user.id))
  return {
    summary: {
      subtotal: p.subtotal,
      addOns: p.lines.filter((l) => l.type === 'addon').map((l) => ({ name: l.name, price: l.price, qty: l.qty })),
      addOnsTotal: p.addonsTotal, assemblyFee: p.assemblyFee,
      shipping: { fee: ship.fee, zoneName: ship.zone?.name ?? null, area: ship.zone?.area ?? null, status: shippingStatus },
      uniqueCode: code, total: p.subtotal + p.addonsTotal + p.assemblyFee + ship.fee + code,
    },
    lines: p.lines.map((l) => ({ type: l.type, name: l.name, price: l.price, qty: l.qty, variantLabel: l.variantLabel ?? null, color: l.color ?? null, image: l.image })),
    issues: p.issues,
    quoteToken: code ? quoteToken(user.id, code) : null,
  }
}

export async function createOrder(user, input) {
  await sweepOrders()
  const settings = await getSettings()
  checkSchedule(input, settings)

  const alerts = []
  const order = await withTx(async (db) => {
    const rcp = await resolveRecipient(db, user.id, input)
    const ship = await resolveShipping(db, input, rcp)
    const p = await plan(db, user, input, settings, { lock: true, alerts })
    const code = await pickUniqueCode(db, settings, readQuoteToken(input.quoteToken, user.id))
    const total = p.subtotal + p.addonsTotal + p.assemblyFee + ship.fee + code
    const number = await nextOrderNumber(db)

    const { rows } = await db.query(
      `INSERT INTO orders (order_number, user_id, status, delivery_method, recipient_name, recipient_phone, address, district_city, postal_code, landmark,
                           delivery_date, delivery_slot, card_message, note, subtotal, shipping_fee, unique_code, total, assembly_fee, addons_total,
                           zone_id, zone_name, shipping_area, design_id, payment_deadline)
       VALUES ($1,$2,'pending_payment',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23, now() + ($24 || ' hours')::interval)
       RETURNING *`,
      [number, user.id, input.deliveryMethod, rcp.name, rcp.phone, rcp.street, rcp.districtCity, rcp.postalCode, rcp.landmark,
       input.deliveryDate, input.deliverySlot ?? null, input.cardMessage, input.note, p.subtotal, ship.fee, code, total, p.assemblyFee, p.addonsTotal,
       ship.zone?.id ?? null, ship.zone?.name ?? null, ship.zone?.area ?? null, input.designId ?? null, String(settings.payment_deadline_hours)])
    const o = rows[0]
    for (const l of p.lines) {
      await db.query(
        `INSERT INTO order_items (order_id, item_type, ref_id, name, price, qty, variant_key, variant_label, color, image)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [o.id, l.type, l.ref, l.name, l.price, l.qty, l.variantKey ?? null, l.variantLabel ?? null, l.color ?? null, l.image ?? null])
    }
    if (p.cartIds.length) await db.query('DELETE FROM cart_items WHERE id = ANY($1::uuid[])', [p.cartIds])

    if (input.saveAddress && !input.addressId) {
      const first = (await db.query('SELECT 1 FROM addresses WHERE user_id = $1 LIMIT 1', [user.id])).rowCount === 0
      await db.query(
        `INSERT INTO addresses (user_id, label, recipient_name, phone, street, district_city, postal_code, landmark, is_default)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [user.id, input.addressLabel || 'Rumah', rcp.name, rcp.phone, rcp.street, rcp.districtCity, rcp.postalCode, rcp.landmark, first])
    }

    await logStatus(db, o, 'pending_payment', 'Pesanan dibuat', user)
    await notifyAdmins(db, o.id, 'Pesanan baru', `${o.order_number} · ${rcp.name} · Menunggu pembayaran`, 'order')
    await notifyStockAlerts(db, alerts, alertCopy)
    return o
  })
  return order
}

/* ======================================================== transisi */

const lockOrder = async (db, id) => {
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id])
  if (!rows[0]) throw new AppError('Pesanan tidak ditemukan.', 404, { code: 'ORDER_NOT_FOUND' })
  return rows[0]
}
const wrongState = (o) =>
  new AppError(`Aksi ini tidak tersedia untuk pesanan berstatus "${STATUS_LABEL[o.status]}".`, 409, { code: 'INVALID_STATE' })

export async function attachPaymentProof(user, orderId, file, { senderName, transferDate }) {
  await sweepOrders({ force: true })
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.user_id !== user.id) throw new AppError('Pesanan tidak ditemukan.', 404, { code: 'ORDER_NOT_FOUND' })
    if (o.status === 'expired') throw new AppError('Pesanan ini sudah kedaluwarsa. Silakan buat pesanan baru.', 409, { code: 'ORDER_EXPIRED' })
    if (!OPEN_STATUSES.includes(o.status)) throw wrongState(o)

    const created = new Date(o.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })
    if (transferDate > wibNow().date) throw validationError('transferDate', 'Tanggal transfer tidak boleh di masa depan.')
    if (transferDate < created) throw validationError('transferDate', 'Tanggal transfer tidak boleh sebelum pesanan dibuat.')

    if (!o.stock_locked) await relockOrder(db, o.id) // pesanan yang sempat ditolak: stok dilepas, kunci lagi

    const f = await db.query(
      `INSERT INTO files (kind, mime, size, data, owner_id) VALUES ('payment_proof',$1,$2,$3,$4) RETURNING id`,
      [file.mime, file.buffer.length, file.buffer, user.id])
    await db.query(
      'INSERT INTO payments (order_id, file_id, sender_name, transfer_date, original_name) VALUES ($1,$2,$3,$4,$5)',
      [o.id, f.rows[0].id, senderName, transferDate, (file.originalname ?? 'bukti-transfer').slice(0, 120)])
    const upd = (await db.query(`UPDATE orders SET status='awaiting_verification', updated_at=now() WHERE id=$1 RETURNING *`, [o.id])).rows[0]
    await logStatus(db, upd, 'awaiting_verification', 'Mengunggah bukti bayar', user)
    await notifyAdmins(db, upd.id, 'Bukti bayar baru masuk', `${upd.order_number} · ${upd.recipient_name} · ${rupiah(upd.total)}`, 'payment')
    return upd
  })
  return order
}

export async function verifyPayment(admin, orderId) {
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.status !== 'awaiting_verification') throw wrongState(o)
    await db.query(
      `UPDATE payments SET status='verified', reviewed_by=$2, reviewed_at=now()
        WHERE id = (SELECT id FROM payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1)`, [o.id, admin.id])
    const upd = (await db.query(
      `UPDATE orders SET status='processing', paid_at=now(), receipt_issued_at=now(), updated_at=now() WHERE id=$1 RETURNING *`, [o.id])).rows[0]
    await logStatus(db, upd, 'processing', 'Pembayaran diverifikasi · struk terbit', admin)
    const first = (await db.query(`SELECT name FROM order_items WHERE order_id = $1 AND item_type <> 'addon' ORDER BY id LIMIT 1`, [o.id])).rows[0]
    await bell(db, upd.user_id, upd.id, 'Struk digital sudah terbit', `Pembayaran ${upd.order_number} terverifikasi oleh admin`, 'payment')
    await bell(db, upd.user_id, upd.id, 'Pesanan sedang disiapkan', `Florist sedang merangkai ${first?.name ?? 'pesananmu'}`, 'order')
    return upd
  })
  let attachments
  try {
    const r = await buildReceipt(order.id)
    attachments = [{ filename: r.filename, content: r.buffer }]
  } catch (err) {
    console.error('[receipt] gagal membuat struk:', err.message)
  }
  await emailFromTemplate(order, 'payment_received', {}, attachments)
  await emailFromTemplate(order, 'processing')
  return order
}

export async function rejectPayment(admin, orderId, { reasonCode, note }) {
  const settings = await getSettings()
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.status !== 'awaiting_verification') throw wrongState(o)
    await db.query(
      `UPDATE payments SET status='rejected', reject_code=$2, reject_reason=$3, reviewed_by=$4, reviewed_at=now()
        WHERE id = (SELECT id FROM payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1)`, [o.id, reasonCode, note, admin.id])
    // Sesuai Figma: stok dikembalikan ke inventaris; pelanggan boleh unggah ulang (stok dikunci lagi saat itu).
    await releaseOrders(db, [o.id])
    const upd = (await db.query(
      `UPDATE orders SET status='rejected', reminder_sent_at = NULL, payment_deadline = now() + ($2 || ' hours')::interval, updated_at=now()
        WHERE id=$1 RETURNING *`, [o.id, String(settings.payment_deadline_hours)])).rows[0]
    await logStatus(db, upd, 'rejected', `Pembayaran ditolak: ${REJECT_REASONS[reasonCode]}. ${note}`, admin)
    await bell(db, upd.user_id, upd.id, 'Pembayaran ditolak', `${upd.order_number}: ${REJECT_REASONS[reasonCode]}. ${note} Silakan unggah ulang bukti transfer.`, 'payment')
    return upd
  })
  await emailFromTemplate(order, 'payment_rejected', { alasan: `${REJECT_REASONS[reasonCode]}. ${note}` })
  return order
}

export async function shipOrder(admin, orderId, courierNote) {
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.status !== 'processing') throw wrongState(o)
    const upd = (await db.query(
      `UPDATE orders SET status='shipped', shipped_at=now(), courier_note=$2, updated_at=now() WHERE id=$1 RETURNING *`, [o.id, courierNote || null])).rows[0]
    await logStatus(db, upd, 'shipped', courierNote ? `Pesanan dikirim · ${courierNote}` : 'Pesanan dikirim', admin)
    await bell(db, upd.user_id, upd.id, 'Pesanan sedang dikirim', `Pesanan ${upd.order_number} dalam perjalanan.${courierNote ? ` ${courierNote}` : ''}`, 'order')
    return upd
  })
  await emailFromTemplate(order, 'shipped', { catatan_kurir: courierNote })
  return order
}

export async function completeOrder(admin, orderId) {
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    // Pesanan ambil sendiri (pickup) boleh langsung selesai dari "Diproses".
    const ok = o.status === 'shipped' || (o.status === 'processing' && o.delivery_method === 'pickup')
    if (!ok) throw wrongState(o)
    const upd = (await db.query(`UPDATE orders SET status='completed', completed_at=now(), updated_at=now() WHERE id=$1 RETURNING *`, [o.id])).rows[0]
    await logStatus(db, upd, 'completed', 'Pesanan selesai · diterima pelanggan', admin)
    await bell(db, upd.user_id, upd.id, 'Pesanan selesai', `Pesanan ${upd.order_number} selesai. Terima kasih sudah memesan di by.Ficlo!`, 'order')
    return upd
  })
  await emailFromTemplate(order, 'completed')
  return order
}

// Pelanggan hanya boleh membatalkan sebelum mengunggah bukti; admin juga boleh saat menunggu verifikasi.
export async function cancelOrder(actor, orderId) {
  const isAdmin = actor.role === 'admin'
  return withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (!isAdmin && o.user_id !== actor.id) throw new AppError('Pesanan tidak ditemukan.', 404, { code: 'ORDER_NOT_FOUND' })
    const allowed = isAdmin ? [...OPEN_STATUSES, 'awaiting_verification'] : OPEN_STATUSES
    if (!allowed.includes(o.status)) throw wrongState(o)
    const upd = (await db.query(`UPDATE orders SET status='cancelled', updated_at=now() WHERE id=$1 RETURNING *`, [o.id])).rows[0]
    await releaseOrders(db, [o.id])
    await logStatus(db, upd, 'cancelled', isAdmin ? 'Dibatalkan oleh admin' : 'Dibatalkan oleh pelanggan', actor)
    await bell(db, upd.user_id, upd.id, 'Pesanan dibatalkan', `Pesanan ${upd.order_number} dibatalkan. Stok dikembalikan.`, 'order')
    return upd
  })
}

export { outOfStock, actorLabel }
