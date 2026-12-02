import crypto from 'node:crypto'
import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings, toSettings } from '../services/settings.js'
import { advanceStatus, cancelOrder, expireOverdueOrders, hydrateOrder, rejectPayment, toOrder, verifyPayment } from '../services/orders.js'
import { toProduct } from './products.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = (what) => new AppError(`${what} not found.`, 404, { code: 'NOT_FOUND' })
const absoluteUrl = (req, path) => `${process.env.PUBLIC_API_URL ?? `${req.protocol}://${req.get('host')}`}${path}`

/* ------------------------------------------------------------ dashboard */

export const overview = asyncHandler(async (_req, res) => {
  await expireOverdueOrders()
  const [byStatus, today, month, lowProducts, lowInventory] = await Promise.all([
    query('SELECT status, count(*)::int AS n FROM orders GROUP BY status'),
    query(`SELECT count(*)::int AS orders FROM orders WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = (now() AT TIME ZONE 'Asia/Jakarta')::date`),
    query(`SELECT COALESCE(sum(total),0)::int AS revenue, count(*)::int AS orders FROM orders
            WHERE status IN ('processing','ready','completed')
              AND date_trunc('month', paid_at AT TIME ZONE 'Asia/Jakarta') = date_trunc('month', now() AT TIME ZONE 'Asia/Jakarta')`),
    query('SELECT id, name, stock, min_stock FROM products WHERE stock <= min_stock ORDER BY stock ASC, name LIMIT 20'),
    query('SELECT id, name, stock, min_stock FROM inventory_items WHERE active AND stock <= min_stock ORDER BY stock ASC, name LIMIT 20'),
  ])
  const counts = Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n]))
  ok(res, {
    ordersByStatus: counts,
    awaitingVerification: counts.awaiting_verification ?? 0,
    ordersToday: today.rows[0].orders,
    paidOrdersThisMonth: month.rows[0].orders,
    revenueThisMonth: month.rows[0].revenue,
    lowStock: {
      products: lowProducts.rows.map((r) => ({ id: r.id, name: r.name, stock: r.stock, minStock: r.min_stock })),
      inventory: lowInventory.rows.map((r) => ({ id: r.id, name: r.name, stock: r.stock, minStock: r.min_stock })),
    },
  })
})

/* -------------------------------------------------------------- pesanan */

export const listOrders = asyncHandler(async (req, res) => {
  await expireOverdueOrders()
  const q = req.validatedQuery
  const where = []
  const params = []
  const add = (v) => { params.push(v); return `$${params.length}` }
  if (q.status) where.push(`o.status = ${add(q.status)}`)
  if (q.q) {
    const like = `%${q.q.replace(/[\\%_]/g, '\\$&')}%`
    const p = add(like)
    where.push(`(o.order_number ILIKE ${p} OR o.recipient_name ILIKE ${p} OR u.email ILIKE ${p})`)
  }
  if (q.from) where.push(`(o.created_at AT TIME ZONE 'Asia/Jakarta')::date >= ${add(q.from)}::date`)
  if (q.to) where.push(`(o.created_at AT TIME ZONE 'Asia/Jakarta')::date <= ${add(q.to)}::date`)
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const base = `FROM orders o JOIN users u ON u.id = o.user_id ${w}`
  const countParams = [...params]
  const limitP = add(q.limit)
  const offsetP = add((q.page - 1) * q.limit)
  const [list, count] = await Promise.all([
    query(`SELECT o.*, u.email, u.name AS customer_name ${base} ORDER BY (o.status = 'awaiting_verification') DESC, o.created_at DESC LIMIT ${limitP} OFFSET ${offsetP}`, params),
    query(`SELECT count(*)::int AS total ${base}`, countParams),
  ])
  ok(res, {
    items: list.rows.map((o) => toOrder(o, { customer: { email: o.email, name: o.customer_name } })),
    total: count.rows[0].total, page: q.page, pageSize: q.limit,
  })
})

export const getOrder = asyncHandler(async (req, res) => {
  await expireOverdueOrders()
  const { rows } = await query('SELECT * FROM orders WHERE id = $1', [req.params.id])
  if (!rows[0]) throw notFound('Order')
  ok(res, await hydrateOrder(rows[0], { admin: true }))
})

export const verify = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await verifyPayment(req.user, req.params.id), { admin: true })))
export const reject = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await rejectPayment(req.user, req.params.id, req.body.reason), { admin: true })))
export const setStatus = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await advanceStatus(req.user, req.params.id, req.body.status), { admin: true })))
export const cancel = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await cancelOrder(req.user, req.params.id), { admin: true })))

/* --------------------------------------------------------------- produk */

const productColumns = { name: 'name', category: 'category', ingredients: 'ingredients', price: 'price', image: 'image',
  flowerType: 'flower_type', occasion: 'occasion', color: 'color', recipient: 'recipient', stock: 'stock', minStock: 'min_stock', bestSeller: 'best_seller' }

export const listProducts = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT * FROM products ORDER BY sort_order ASC')
  ok(res, { items: rows.map((r) => ({ ...toProduct(r), minStock: r.min_stock, lowStock: r.stock <= r.min_stock })) })
})

export const createProduct = asyncHandler(async (req, res) => {
  const b = req.body
  const id = b.id ?? `p-${crypto.randomBytes(4).toString('hex')}`
  try {
    const { rows } = await query(
      `INSERT INTO products (id, name, category, ingredients, price, image, flower_type, occasion, color, recipient, stock, min_stock, best_seller)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [id, b.name, b.category, b.ingredients ?? null, b.price, b.image || null, b.flowerType, b.occasion, b.color, b.recipient, b.stock, b.minStock, b.bestSeller]
    )
    ok(res, { ...toProduct(rows[0]), minStock: rows[0].min_stock }, 201)
  } catch (err) {
    if (err.code === '23505') throw new AppError('A product with this ID already exists.', 409, { code: 'DUPLICATE', errors: [{ field: 'id', message: 'This ID is already used.' }] })
    throw err
  }
})

export const updateProduct = asyncHandler(async (req, res) => {
  const sets = []
  const params = [req.params.id]
  for (const [key, col] of Object.entries(productColumns)) {
    if (req.body[key] !== undefined) {
      params.push(key === 'image' ? req.body[key] || null : req.body[key])
      sets.push(`${col} = $${params.length}`)
    }
  }
  if (!sets.length) throw new AppError('Nothing to update.', 400, { code: 'VALIDATION_ERROR' })
  const { rows } = await query(`UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, params)
  if (!rows[0]) throw notFound('Product')
  ok(res, { ...toProduct(rows[0]), minStock: rows[0].min_stock })
})

export const deleteProduct = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM products WHERE id = $1', [req.params.id])
  if (!rowCount) throw notFound('Product')
  res.json({ status: 'success', message: 'Product deleted.' })
})

export const uploadProductImage = asyncHandler(async (req, res) => {
  const exists = await query('SELECT 1 FROM products WHERE id = $1', [req.params.id])
  if (!exists.rowCount) throw notFound('Product')
  const f = await query(`INSERT INTO files (kind, mime, size, data, owner_id) VALUES ('product_image',$1,$2,$3,$4) RETURNING id`,
    [req.file.mime, req.file.buffer.length, req.file.buffer, req.user.id])
  const url = absoluteUrl(req, `/api/v1/files/${f.rows[0].id}`)
  const { rows } = await query('UPDATE products SET image = $2, updated_at = now() WHERE id = $1 RETURNING *', [req.params.id, url])
  ok(res, toProduct(rows[0]))
})

/* ------------------------------------------------------------ inventaris */

const toInventory = (r) => ({ id: r.id, name: r.name, type: r.type, price: r.price, stock: r.stock, minStock: r.min_stock,
  image: r.image, color: r.color, active: r.active, lowStock: r.stock <= r.min_stock })
const inventoryColumns = { name: 'name', type: 'type', price: 'price', stock: 'stock', minStock: 'min_stock', image: 'image', color: 'color', active: 'active' }

export const listInventory = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT * FROM inventory_items ORDER BY type, name')
  ok(res, { items: rows.map(toInventory) })
})

export const createInventory = asyncHandler(async (req, res) => {
  const b = req.body
  const { rows } = await query(
    `INSERT INTO inventory_items (name, type, price, stock, min_stock, image, color, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [b.name, b.type, b.price, b.stock, b.minStock, b.image || null, b.color || null, b.active]
  )
  ok(res, toInventory(rows[0]), 201)
})

export const updateInventory = asyncHandler(async (req, res) => {
  const sets = []
  const params = [req.params.id]
  for (const [key, col] of Object.entries(inventoryColumns)) {
    if (req.body[key] !== undefined) {
      params.push(['image', 'color'].includes(key) ? req.body[key] || null : req.body[key])
      sets.push(`${col} = $${params.length}`)
    }
  }
  if (!sets.length) throw new AppError('Nothing to update.', 400, { code: 'VALIDATION_ERROR' })
  const { rows } = await query(`UPDATE inventory_items SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, params)
  if (!rows[0]) throw notFound('Inventory item')
  ok(res, toInventory(rows[0]))
})

export const deleteInventory = asyncHandler(async (req, res) => {
  // Item yang sudah dipakai di desain/pesanan cukup dinonaktifkan agar riwayat tidak rusak.
  const used = await query(`SELECT 1 FROM order_items WHERE item_type='inventory' AND ref_id = $1::text LIMIT 1`, [req.params.id])
  if (used.rowCount) {
    const { rowCount } = await query('UPDATE inventory_items SET active = FALSE, updated_at = now() WHERE id = $1', [req.params.id])
    if (!rowCount) throw notFound('Inventory item')
    return res.json({ status: 'success', message: 'Item is used in past orders, so it was deactivated instead of deleted.' })
  }
  const { rowCount } = await query('DELETE FROM inventory_items WHERE id = $1', [req.params.id])
  if (!rowCount) throw notFound('Inventory item')
  res.json({ status: 'success', message: 'Item deleted.' })
})

/* ------------------------------------------------------------ pengaturan */

export const getSettingsHandler = asyncHandler(async (_req, res) => ok(res, toSettings(await getSettings())))

const settingsColumns = { bankName: 'bank_name', accountNumber: 'bca_account_number', accountName: 'bca_account_name', cutoffHour: 'cutoff_hour',
  paymentDeadlineHours: 'payment_deadline_hours', shippingFee: 'shipping_fee', whatsappNumber: 'whatsapp_number' }

export const updateSettings = asyncHandler(async (req, res) => {
  const sets = []
  const params = []
  for (const [key, col] of Object.entries(settingsColumns)) {
    if (req.body[key] !== undefined) {
      params.push(['accountNumber', 'accountName'].includes(key) ? req.body[key] || null : req.body[key])
      sets.push(`${col} = $${params.length}`)
    }
  }
  if (!sets.length) throw new AppError('Nothing to update.', 400, { code: 'VALIDATION_ERROR' })
  const { rows } = await query(`UPDATE store_settings SET ${sets.join(', ')}, updated_at = now() WHERE id = 1 RETURNING *`, params)
  ok(res, toSettings(rows[0]))
})

/* ------------------------------------------------------------- laporan */

// Rekap penjualan dari pesanan yang pembayarannya sudah terverifikasi (tanggal WIB).
export const salesReport = asyncHandler(async (req, res) => {
  const { granularity, from, to } = req.validatedQuery
  const unit = granularity === 'monthly' ? 'month' : 'day'
  const fmt = granularity === 'monthly' ? 'YYYY-MM' : 'YYYY-MM-DD'
  const params = []
  const where = [`o.status IN ('processing','ready','completed')`]
  if (from) { params.push(from); where.push(`(o.paid_at AT TIME ZONE 'Asia/Jakarta')::date >= $${params.length}::date`) }
  if (to) { params.push(to); where.push(`(o.paid_at AT TIME ZONE 'Asia/Jakarta')::date <= $${params.length}::date`) }
  const w = where.join(' AND ')
  const [series, top, totals] = await Promise.all([
    query(`SELECT to_char(date_trunc('${unit}', o.paid_at AT TIME ZONE 'Asia/Jakarta'), '${fmt}') AS period,
                  count(*)::int AS orders, sum(o.total)::int AS revenue
             FROM orders o WHERE ${w} GROUP BY 1 ORDER BY 1`, params),
    query(`SELECT i.name, sum(i.qty)::int AS qty, sum(i.qty * i.price)::int AS revenue
             FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${w}
            GROUP BY i.name ORDER BY qty DESC, revenue DESC LIMIT 10`, params),
    query(`SELECT count(*)::int AS orders, COALESCE(sum(o.total),0)::int AS revenue FROM orders o WHERE ${w}`, params),
  ])
  ok(res, { granularity, totals: totals.rows[0], series: series.rows, topProducts: top.rows })
})
