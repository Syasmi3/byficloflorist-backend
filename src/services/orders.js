import { query, withTx } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { orderWindow, wibNow } from '../utils/time.js'
import { getSettings } from './settings.js'
import { emailCustomer, notifyAdmins, recordStatus } from './notify.js'
import { buildReceipt } from './receipt.js'

export const OPEN_STATUSES = ['pending_payment', 'payment_rejected']
export const PAID_STATUSES = ['processing', 'ready', 'completed']

/* ---------------------------------------------------------------- stok */

// Kembalikan stok pesanan yang batal/kedaluwarsa (produk & item inventaris game).
async function releaseStock(db, orderIds) {
  await db.query(
    `UPDATE products p SET stock = p.stock + s.q, updated_at = now()
       FROM (SELECT ref_id, sum(qty)::int AS q FROM order_items
              WHERE order_id = ANY($1::uuid[]) AND item_type = 'product' GROUP BY ref_id) s
      WHERE p.id = s.ref_id`,
    [orderIds]
  )
  await db.query(
    `UPDATE inventory_items i SET stock = i.stock + s.q, updated_at = now()
       FROM (SELECT ref_id, sum(qty)::int AS q FROM order_items
              WHERE order_id = ANY($1::uuid[]) AND item_type = 'inventory' GROUP BY ref_id) s
      WHERE i.id::text = s.ref_id`,
    [orderIds]
  )
}

let lastSweep = 0
// Pesanan yang melewati batas bayar -> "expired" + stok dilepas. Dipanggil "malas" (lazy) saat
// pesanan dibaca/dibuat, jadi tetap benar di Vercel yang tidak punya proses berjalan terus.
export async function expireOverdueOrders({ force = false } = {}) {
  if (!force && Date.now() - lastSweep < 10_000) return []
  lastSweep = Date.now()
  const expired = await withTx(async (db) => {
    const { rows } = await db.query(
      `UPDATE orders SET status = 'expired', updated_at = now()
        WHERE status IN ('pending_payment','payment_rejected') AND payment_deadline < now()
        RETURNING id, user_id, order_number`
    )
    if (rows.length) {
      await releaseStock(db, rows.map((r) => r.id))
      for (const o of rows) await recordStatus(db, o, 'expired', { note: 'Payment deadline passed.' })
    }
    return rows
  })
  for (const o of expired) await emailCustomer(o, 'expired')
  return expired
}

/* ------------------------------------------------------------- pemetaan */

const toItem = (i) => ({ type: i.item_type, id: i.ref_id, name: i.name, price: i.price, qty: i.qty, subtotal: i.price * i.qty })

export function toOrder(o, { items = [], logs = [], payment = null, settings = null, customer = null } = {}) {
  const open = OPEN_STATUSES.includes(o.status)
  return {
    id: o.id,
    orderNumber: o.order_number,
    status: o.status,
    deliveryMethod: o.delivery_method,
    recipientName: o.recipient_name,
    recipientPhone: o.recipient_phone,
    address: o.address,
    deliveryDate: o.delivery_date,
    note: o.note,
    items: items.map(toItem),
    subtotal: o.subtotal,
    shippingFee: o.shipping_fee,
    uniqueCode: o.unique_code,
    total: o.total,
    paymentDeadline: o.payment_deadline,
    receiptAvailable: Boolean(o.receipt_issued_at),
    createdAt: o.created_at,
    payment: payment && {
      status: payment.status,
      rejectReason: payment.reject_reason,
      uploadedAt: payment.created_at,
    },
    paymentInstructions: open && settings
      ? { bankName: settings.bank_name, accountNumber: settings.bca_account_number, accountName: settings.bca_account_name, amount: o.total, deadline: o.payment_deadline }
      : null,
    timeline: logs.map((l) => ({ status: l.status, note: l.note, at: l.created_at })),
    ...(customer && { customer: { email: customer.email, name: customer.name } }),
  }
}

export async function hydrateOrder(row, { admin = false } = {}) {
  const [items, logs, pay, settings] = await Promise.all([
    query('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id', [row.id]),
    query('SELECT status, note, created_at FROM order_status_logs WHERE order_id = $1 ORDER BY id', [row.id]),
    query('SELECT status, reject_reason, created_at FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1', [row.id]),
    getSettings(),
  ])
  let customer = null
  if (admin) customer = (await query('SELECT email, name FROM users WHERE id = $1', [row.user_id])).rows[0]
  return toOrder(row, { items: items.rows, logs: logs.rows, payment: pay.rows[0] ?? null, settings, customer })
}

/* ------------------------------------------------------------ pembuatan */

async function nextOrderNumber(db) {
  const { date } = wibNow()
  const { rows } = await db.query(
    `INSERT INTO order_counters (day, n) VALUES ($1, 1)
     ON CONFLICT (day) DO UPDATE SET n = order_counters.n + 1 RETURNING n`,
    [date]
  )
  return `BF-${date.replaceAll('-', '')}${String(rows[0].n).padStart(4, '0')}`
}

// Kode unik 1-999 yang belum dipakai pesanan terbuka lain, supaya mutasi rekening mudah dicocokkan.
async function pickUniqueCode(db) {
  const { rows } = await db.query(
    `SELECT unique_code FROM orders WHERE status IN ('pending_payment','payment_rejected','awaiting_verification')`
  )
  const used = new Set(rows.map((r) => r.unique_code))
  for (let i = 0; i < 50; i++) {
    const code = 1 + Math.floor(Math.random() * 999)
    if (!used.has(code)) return code
  }
  return 1 + Math.floor(Math.random() * 999)
}

const outOfStock = (name) =>
  new AppError(`Not enough stock for ${name}.`, 409, { code: 'OUT_OF_STOCK', errors: [{ field: 'items', message: `Not enough stock for ${name}.` }] })

export async function createOrder(user, input) {
  await expireOverdueOrders()
  const settings = await getSettings()
  const win = orderWindow(settings.cutoff_hour)
  if (input.deliveryDate < win.minDate || input.deliveryDate > win.maxDate) {
    const message = win.afterCutoff
      ? `Orders placed after ${String(settings.cutoff_hour).padStart(2, '0')}:00 WIB are scheduled from tomorrow (${win.minDate}) onwards.`
      : `Please choose a date between ${win.minDate} and ${win.maxDate}.`
    throw new AppError(message, 400, { code: 'INVALID_DELIVERY_DATE', errors: [{ field: 'deliveryDate', message }] })
  }

  const order = await withTx(async (db) => {
    const lines = []

    // Kunci stok: UPDATE bersyarat (stock >= qty) -> aman dari pesanan serentak (race condition).
    const productQty = new Map()
    for (const it of input.items) productQty.set(it.productId, (productQty.get(it.productId) ?? 0) + it.qty)
    for (const [id, qty] of [...productQty].sort(([a], [b]) => a.localeCompare(b))) {
      const { rows } = await db.query(
        'UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1 AND stock >= $2 RETURNING name, price',
        [id, qty]
      )
      if (!rows[0]) {
        const ex = await db.query('SELECT name FROM products WHERE id = $1', [id])
        if (!ex.rows[0]) throw new AppError('Product not found.', 404, { code: 'PRODUCT_NOT_FOUND' })
        throw outOfStock(ex.rows[0].name)
      }
      lines.push({ type: 'product', ref: id, name: rows[0].name, price: rows[0].price, qty })
    }

    if (input.designId) {
      const d = await db.query('SELECT items FROM bouquet_designs WHERE id = $1 AND user_id = $2', [input.designId, user.id])
      if (!d.rows[0]) throw new AppError('Bouquet design not found.', 404, { code: 'DESIGN_NOT_FOUND' })
      const itemQty = new Map()
      for (const it of d.rows[0].items) itemQty.set(it.itemId, (itemQty.get(it.itemId) ?? 0) + it.qty)
      for (const [id, qty] of [...itemQty].sort(([a], [b]) => a.localeCompare(b))) {
        const { rows } = await db.query(
          'UPDATE inventory_items SET stock = stock - $2, updated_at = now() WHERE id = $1 AND active AND stock >= $2 RETURNING name, price',
          [id, qty]
        )
        if (!rows[0]) {
          const ex = await db.query('SELECT name FROM inventory_items WHERE id = $1', [id])
          throw outOfStock(ex.rows[0]?.name ?? 'a design item')
        }
        lines.push({ type: 'inventory', ref: id, name: rows[0].name, price: rows[0].price, qty })
      }
    }

    const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0)
    const shipping = input.deliveryMethod === 'delivery' ? settings.shipping_fee : 0
    const uniqueCode = await pickUniqueCode(db)
    const orderNumber = await nextOrderNumber(db)

    const { rows } = await db.query(
      `INSERT INTO orders (order_number, user_id, status, delivery_method, recipient_name, recipient_phone, address,
                           delivery_date, note, subtotal, shipping_fee, unique_code, total, payment_deadline)
       VALUES ($1,$2,'pending_payment',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now() + ($13 || ' hours')::interval)
       RETURNING *`,
      [orderNumber, user.id, input.deliveryMethod, input.recipientName, input.recipientPhone, input.address,
       input.deliveryDate, input.note, subtotal, shipping, uniqueCode, subtotal + shipping + uniqueCode,
       String(settings.payment_deadline_hours)]
    )
    const o = rows[0]
    for (const l of lines) {
      await db.query('INSERT INTO order_items (order_id, item_type, ref_id, name, price, qty) VALUES ($1,$2,$3,$4,$5,$6)',
        [o.id, l.type, l.ref, l.name, l.price, l.qty])
    }
    await recordStatus(db, o, 'pending_payment')
    return o
  })

  await emailCustomer(order, 'pending_payment')
  return order
}

/* --------------------------------------------------------------- transisi */

const lockOrder = async (db, id) => {
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id])
  if (!rows[0]) throw new AppError('Order not found.', 404, { code: 'ORDER_NOT_FOUND' })
  return rows[0]
}
const wrongState = (o) =>
  new AppError(`This action is not available for an order that is "${o.status}".`, 409, { code: 'INVALID_STATE' })

export async function attachPaymentProof(user, orderId, file) {
  await expireOverdueOrders({ force: true })
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.user_id !== user.id) throw new AppError('Order not found.', 404, { code: 'ORDER_NOT_FOUND' })
    if (o.status === 'expired') throw new AppError('This order has expired. Please place a new order.', 409, { code: 'ORDER_EXPIRED' })
    if (!OPEN_STATUSES.includes(o.status)) throw wrongState(o)
    const f = await db.query(
      `INSERT INTO files (kind, mime, size, data, owner_id) VALUES ('payment_proof',$1,$2,$3,$4) RETURNING id`,
      [file.mime, file.buffer.length, file.buffer, user.id]
    )
    await db.query('INSERT INTO payments (order_id, file_id) VALUES ($1,$2)', [o.id, f.rows[0].id])
    const upd = (await db.query(`UPDATE orders SET status='awaiting_verification', updated_at=now() WHERE id=$1 RETURNING *`, [o.id])).rows[0]
    await recordStatus(db, upd, 'awaiting_verification')
    await notifyAdmins(db, upd, 'Payment proof to verify', `Order ${upd.order_number} (Rp ${upd.total.toLocaleString('id-ID')}) is waiting for verification.`)
    return upd
  })
  await emailCustomer(order, 'awaiting_verification')
  return order
}

export async function verifyPayment(admin, orderId) {
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.status !== 'awaiting_verification') throw wrongState(o)
    await db.query(
      `UPDATE payments SET status='verified', reviewed_by=$2, reviewed_at=now()
        WHERE id = (SELECT id FROM payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1)`,
      [o.id, admin.id]
    )
    const upd = (await db.query(
      `UPDATE orders SET status='processing', paid_at=now(), receipt_issued_at=now(), updated_at=now() WHERE id=$1 RETURNING *`, [o.id]
    )).rows[0]
    await recordStatus(db, upd, 'processing', { actorId: admin.id, note: 'Payment verified.' })
    return upd
  })
  let attachments
  try {
    const r = await buildReceipt(order.id)
    attachments = [{ filename: r.filename, content: r.buffer }]
  } catch (err) {
    console.error('[receipt] gagal membuat struk:', err.message)
  }
  await emailCustomer(order, 'processing', { attachments })
  return order
}

export async function rejectPayment(admin, orderId, reason) {
  const settings = await getSettings()
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (o.status !== 'awaiting_verification') throw wrongState(o)
    await db.query(
      `UPDATE payments SET status='rejected', reject_reason=$2, reviewed_by=$3, reviewed_at=now()
        WHERE id = (SELECT id FROM payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1)`,
      [o.id, reason, admin.id]
    )
    // Beri waktu bayar baru supaya pelanggan bisa unggah ulang sebelum pesanan kedaluwarsa.
    const upd = (await db.query(
      `UPDATE orders SET status='payment_rejected', payment_deadline = now() + ($2 || ' hours')::interval, updated_at=now()
        WHERE id=$1 RETURNING *`, [o.id, String(settings.payment_deadline_hours)]
    )).rows[0]
    await recordStatus(db, upd, 'payment_rejected', { actorId: admin.id, reason })
    return upd
  })
  await emailCustomer(order, 'payment_rejected', { reason })
  return order
}

const NEXT = { processing: 'ready', ready: 'completed' }
export async function advanceStatus(admin, orderId, status) {
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (NEXT[o.status] !== status) {
      throw new AppError(`Cannot change status from "${o.status}" to "${status}".`, 409, { code: 'INVALID_TRANSITION' })
    }
    const upd = (await db.query('UPDATE orders SET status=$2, updated_at=now() WHERE id=$1 RETURNING *', [o.id, status])).rows[0]
    await recordStatus(db, upd, status, { actorId: admin.id })
    return upd
  })
  await emailCustomer(order, status)
  return order
}

// Pelanggan hanya boleh membatalkan sebelum mengunggah bukti; admin juga boleh saat menunggu verifikasi.
export async function cancelOrder(actor, orderId) {
  const isAdmin = actor.role === 'admin'
  const order = await withTx(async (db) => {
    const o = await lockOrder(db, orderId)
    if (!isAdmin && o.user_id !== actor.id) throw new AppError('Order not found.', 404, { code: 'ORDER_NOT_FOUND' })
    const allowed = isAdmin ? [...OPEN_STATUSES, 'awaiting_verification'] : OPEN_STATUSES
    if (!allowed.includes(o.status)) throw wrongState(o)
    const upd = (await db.query(`UPDATE orders SET status='cancelled', updated_at=now() WHERE id=$1 RETURNING *`, [o.id])).rows[0]
    await releaseStock(db, [o.id])
    await recordStatus(db, upd, 'cancelled', { actorId: actor.id, note: isAdmin ? 'Cancelled by admin.' : 'Cancelled by customer.' })
    return upd
  })
  await emailCustomer(order, 'cancelled')
  return order
}
