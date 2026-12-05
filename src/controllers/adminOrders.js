import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings } from '../services/settings.js'
import { cancelOrder, completeOrder, hydrateOrder, rejectPayment, shipOrder, sweepOrders, toOrderCard, verifyPayment, REJECT_REASONS } from '../services/orders.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const STATUSES = ['pending_payment', 'awaiting_verification', 'processing', 'shipped', 'completed', 'rejected', 'expired']

export const listOrders = asyncHandler(async (req, res) => {
  await sweepOrders()
  const q = req.validatedQuery
  const statuses = (q.status ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const where = []
  const params = []
  const add = (v) => { params.push(v); return `$${params.length}` }
  if (statuses.length) where.push(`o.status = ANY(${add(statuses)}::text[])`)
  if (q.q) {
    const p = add(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`)
    where.push(`(o.order_number ILIKE ${p} OR o.recipient_name ILIKE ${p} OR u.email ILIKE ${p} OR COALESCE(u.name,'') ILIKE ${p})`)
  }
  if (q.from) where.push(`(o.created_at AT TIME ZONE 'Asia/Jakarta')::date >= ${add(q.from)}::date`)
  if (q.to) where.push(`(o.created_at AT TIME ZONE 'Asia/Jakarta')::date <= ${add(q.to)}::date`)
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const base = `FROM orders o JOIN users u ON u.id = o.user_id ${w}`
  const countParams = [...params]
  const limitP = add(q.limit)
  const offsetP = add((q.page - 1) * q.limit)

  const [list, count, counts, settings] = await Promise.all([
    query(`SELECT o.*, u.email, u.name AS customer_name ${base}
            ORDER BY (o.status = 'awaiting_verification') DESC, o.created_at DESC LIMIT ${limitP} OFFSET ${offsetP}`, params),
    query(`SELECT count(*)::int AS total ${base}`, countParams),
    query('SELECT status, count(*)::int AS n FROM orders GROUP BY status'),
    getSettings(),
  ])
  const ids = list.rows.map((r) => r.id)
  const items = ids.length ? (await query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [ids])).rows : []

  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]))
  counts.rows.forEach((r) => { if (r.status in byStatus) byStatus[r.status] = r.n })
  ok(res, {
    items: list.rows.map((o) => ({
      ...toOrderCard(o, items.filter((i) => i.order_id === o.id)),
      customer: { name: o.customer_name || o.recipient_name, email: o.email },
    })),
    total: count.rows[0].total, page: q.page, pageSize: q.limit,
    // jumlah per tab status (tidak terpengaruh filter pencarian)
    counts: { all: counts.rows.reduce((a, r) => a + r.n, 0), ...byStatus },
    cards: {
      awaitingVerification: byStatus.awaiting_verification,
      pendingPayment: byStatus.pending_payment,
      processing: byStatus.processing,
      cutoffHour: settings.cutoff_hour,
      paymentDeadlineHours: settings.payment_deadline_hours,
    },
  })
})

export const getOrder = asyncHandler(async (req, res) => {
  await sweepOrders()
  const { rows } = await query('SELECT * FROM orders WHERE id = $1', [req.params.id])
  if (!rows[0]) throw new AppError('Pesanan tidak ditemukan.', 404, { code: 'ORDER_NOT_FOUND' })
  const settings = await getSettings()
  const detail = await hydrateOrder(rows[0], { admin: true })
  ok(res, { ...detail, cutoffHour: settings.cutoff_hour, rejectReasons: Object.entries(REJECT_REASONS).map(([value, label]) => ({ value, label })) })
})

export const verify = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await verifyPayment(req.user, req.params.id), { admin: true })))
export const reject = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await rejectPayment(req.user, req.params.id, req.body), { admin: true })))
export const ship = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await shipOrder(req.user, req.params.id, req.body.courierNote), { admin: true })))
export const complete = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await completeOrder(req.user, req.params.id), { admin: true })))
export const cancel = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await cancelOrder(req.user, req.params.id), { admin: true })))
