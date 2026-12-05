import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings, listAddOns, listZones, matchZone, toAddOn, toZone } from '../services/settings.js'
import { peekProduct, sweepOrders, toOrderCard, OPEN_STATUSES } from '../services/orders.js'
import { orderWindow } from '../utils/time.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = (what) => new AppError(`${what} tidak ditemukan.`, 404, { code: 'NOT_FOUND' })

/* ================================================================ keranjang */

async function loadCart(userId) {
  const { rows } = await query('SELECT * FROM cart_items WHERE user_id = $1 ORDER BY created_at', [userId])
  const items = []
  for (const c of rows) {
    const peek = await peekProduct({ query }, { productId: c.product_id, variantKey: c.variant_key || null, qty: c.qty })
    const p = peek.product
    const available = Boolean(p) && !peek.error && peek.available
    const unit = peek.price ?? p?.price ?? 0
    items.push({
      id: c.id, productId: c.product_id, name: p?.name ?? 'Produk tidak tersedia', image: p?.image ?? null,
      variantKey: c.variant_key || null, variantLabel: peek.variantLabel ?? null, color: c.color || null,
      qty: c.qty, unitPrice: unit, lineTotal: unit * c.qty,
      available, stockLeft: peek.stock ?? 0, statusLabel: available ? 'Stok tersedia' : 'Stok belum tersedia',
    })
  }
  const ready = items.filter((i) => i.available)
  return {
    items,
    summary: {
      count: items.length, itemQty: items.reduce((s, i) => s + i.qty, 0),
      subtotal: ready.reduce((s, i) => s + i.lineTotal, 0), unavailableCount: items.length - ready.length,
    },
  }
}
export const getCart = asyncHandler(async (req, res) => ok(res, await loadCart(req.user.id)))

export const addToCart = asyncHandler(async (req, res) => {
  const { productId, variantKey, color, qty } = req.body
  const peek = await peekProduct({ query }, { productId, variantKey: variantKey || null, qty })
  if (peek.error === 'PRODUCT_NOT_FOUND') throw notFound('Produk')
  if (peek.error === 'VARIANT_REQUIRED') {
    throw new AppError('Pilih ukuran produk terlebih dahulu.', 400, { code: 'VARIANT_REQUIRED', errors: [{ field: 'variantKey', message: 'Pilih ukuran produk.' }] })
  }
  if (color && peek.product.color.length && !peek.product.color.map((c) => c.toLowerCase()).includes(color.toLowerCase())) {
    throw new AppError(`Warna ${color} tidak tersedia untuk produk ini.`, 400, { code: 'COLOR_NOT_AVAILABLE', errors: [{ field: 'color', message: 'Warna tidak tersedia.' }] })
  }
  const existing = (await query(
    'SELECT qty FROM cart_items WHERE user_id = $1 AND product_id = $2 AND variant_key = $3 AND color = $4',
    [req.user.id, productId, variantKey || '', color || ''])).rows[0]
  const total = (existing?.qty ?? 0) + qty
  if (total > peek.stock) {
    const msg = peek.stock > 0 ? `Stok tersisa ${peek.stock}.` : 'Stok produk ini sedang habis.'
    throw new AppError(msg, 409, { code: 'OUT_OF_STOCK', errors: [{ field: 'qty', message: msg }] })
  }
  await query(
    `INSERT INTO cart_items (user_id, product_id, variant_key, color, qty) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (user_id, product_id, variant_key, color) DO UPDATE SET qty = LEAST(cart_items.qty + $5, 20), updated_at = now()`,
    [req.user.id, productId, variantKey || '', color || '', qty])
  ok(res, await loadCart(req.user.id), 201)
})

export const updateCartItem = asyncHandler(async (req, res) => {
  const row = (await query('SELECT * FROM cart_items WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])).rows[0]
  if (!row) throw notFound('Item keranjang')
  const peek = await peekProduct({ query }, { productId: row.product_id, variantKey: row.variant_key || null, qty: req.body.qty })
  if (!peek.error && req.body.qty > peek.stock) {
    const msg = peek.stock > 0 ? `Stok tersisa ${peek.stock}.` : 'Stok produk ini sedang habis.'
    throw new AppError(msg, 409, { code: 'OUT_OF_STOCK', errors: [{ field: 'qty', message: msg }] })
  }
  await query('UPDATE cart_items SET qty = $2, updated_at = now() WHERE id = $1', [row.id, req.body.qty])
  ok(res, await loadCart(req.user.id))
})

export const removeCartItem = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM cart_items WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])
  if (!rowCount) throw notFound('Item keranjang')
  ok(res, await loadCart(req.user.id))
})

export const clearCart = asyncHandler(async (req, res) => {
  await query('DELETE FROM cart_items WHERE user_id = $1', [req.user.id])
  ok(res, await loadCart(req.user.id))
})

/* ================================================================== alamat */

const toAddress = (a) => ({
  id: a.id, label: a.label, recipientName: a.recipient_name, phone: a.phone, street: a.street,
  districtCity: a.district_city, postalCode: a.postal_code, landmark: a.landmark, isDefault: a.is_default,
  fullAddress: [a.street, a.district_city, a.postal_code].filter(Boolean).join(', '),
})
const addressColumns = { label: 'label', recipientName: 'recipient_name', phone: 'phone', street: 'street', districtCity: 'district_city', postalCode: 'postal_code', landmark: 'landmark' }

export const listAddresses = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at', [req.user.id])
  ok(res, { items: rows.map(toAddress) })
})

export const createAddress = asyncHandler(async (req, res) => {
  const b = req.body
  const first = (await query('SELECT 1 FROM addresses WHERE user_id = $1 LIMIT 1', [req.user.id])).rowCount === 0
  const makeDefault = first || b.isDefault === true
  if (makeDefault) await query('UPDATE addresses SET is_default = FALSE WHERE user_id = $1', [req.user.id])
  const { rows } = await query(
    `INSERT INTO addresses (user_id, label, recipient_name, phone, street, district_city, postal_code, landmark, is_default)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [req.user.id, b.label, b.recipientName, b.phone, b.street, b.districtCity, b.postalCode, b.landmark, makeDefault])
  ok(res, toAddress(rows[0]), 201)
})

export const updateAddress = asyncHandler(async (req, res) => {
  const sets = []
  const params = [req.params.id, req.user.id]
  for (const [key, col] of Object.entries(addressColumns)) {
    if (req.body[key] !== undefined) { params.push(req.body[key]); sets.push(`${col} = $${params.length}`) }
  }
  if (req.body.isDefault === true) await query('UPDATE addresses SET is_default = FALSE WHERE user_id = $1', [req.user.id])
  if (req.body.isDefault !== undefined) { params.push(req.body.isDefault); sets.push(`is_default = $${params.length}`) }
  if (!sets.length) throw new AppError('Tidak ada yang diubah.', 400, { code: 'VALIDATION_ERROR' })
  const { rows } = await query(`UPDATE addresses SET ${sets.join(', ')} WHERE id = $1 AND user_id = $2 RETURNING *`, params)
  if (!rows[0]) throw notFound('Alamat')
  ok(res, toAddress(rows[0]))
})

export const deleteAddress = asyncHandler(async (req, res) => {
  const { rows } = await query('DELETE FROM addresses WHERE id = $1 AND user_id = $2 RETURNING is_default', [req.params.id, req.user.id])
  if (!rows[0]) throw notFound('Alamat')
  if (rows[0].is_default) {
    await query('UPDATE addresses SET is_default = TRUE WHERE id = (SELECT id FROM addresses WHERE user_id = $1 ORDER BY created_at LIMIT 1)', [req.user.id])
  }
  res.json({ status: 'success', message: 'Alamat dihapus.' })
})

/* =================================================================== ongkir */

export const shippingZones = asyncHandler(async (_req, res) => ok(res, { items: (await listZones({ onlyActive: true })).map(toZone) }))

export const shippingQuote = asyncHandler(async (req, res) => {
  const zones = await listZones({ onlyActive: true })
  const zone = req.body.zoneId ? zones.find((z) => z.id === req.body.zoneId) : matchZone(req.body.districtCity, zones)
  if (!zone) {
    throw new AppError('Area pengiriman belum terjangkau. Periksa kecamatan/kota atau hubungi admin.', 422,
      { code: 'AREA_NOT_SERVED', errors: [{ field: 'districtCity', message: 'Area belum terjangkau.' }] })
  }
  ok(res, { zone: toZone(zone), fee: zone.fee })
})

/* ============================================================ info checkout */

// Semua yang dibutuhkan form checkout: aturan cut-off, jam kirim, zona, tambahan, jasa rangkai.
export const checkoutInfo = asyncHandler(async (_req, res) => {
  const s = await getSettings()
  const win = orderWindow(s.cutoff_hour)
  ok(res, {
    cutoffHour: s.cutoff_hour, afterCutoff: win.afterCutoff, minDate: win.minDate, maxDate: win.maxDate,
    deliverySlots: s.delivery_slots,
    zones: (await listZones({ onlyActive: true })).map(toZone),
    addOns: (await listAddOns({ onlyActive: true })).map(toAddOn),
    assemblyFee: { amount: s.assembly_fee, enabled: s.assembly_fee_enabled },
    uniqueCodeEnabled: s.unique_code_enabled,
    whatsapp: { number: s.whatsapp_number, enabled: s.whatsapp_enabled },
  })
})

/* ============================================================ beranda user */

// Data beranda pelanggan: sapaan, 4 ringkasan, dan "Track Your Order".
export const dashboard = asyncHandler(async (req, res) => {
  await sweepOrders()
  const uid = req.user.id
  const [cart, orders, designs] = await Promise.all([
    loadCart(uid),
    query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [uid]),
    query('SELECT items FROM bouquet_designs WHERE user_id = $1', [uid]),
  ])
  const rows = orders.rows
  const running = rows.filter((o) => ['awaiting_verification', 'processing', 'shipped', 'pending_payment', 'rejected'].includes(o.status))
  const needPay = rows.filter((o) => OPEN_STATUSES.includes(o.status))
  const nearest = needPay.map((o) => o.payment_deadline).sort((a, b) => new Date(a) - new Date(b))[0] ?? null

  const recent = rows.slice(0, 4)
  const items = recent.length ? (await query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [recent.map((o) => o.id)])).rows : []
  ok(res, {
    greetingName: req.user.name || req.user.email.split('@')[0],
    cart: { count: cart.summary.count, subtotal: cart.summary.subtotal },
    runningOrders: { count: running.length, processingCount: running.filter((o) => o.status === 'processing').length },
    needPayment: { count: needPay.length, nearestDeadline: nearest },
    designs: { count: designs.rowCount },
    recentOrders: recent.map((o) => toOrderCard(o, items.filter((i) => i.order_id === o.id))),
  })
})
