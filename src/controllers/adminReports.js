import { query } from '../db/pool.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings } from '../services/settings.js'
import { sweepOrders, toOrderCard } from '../services/orders.js'
import { addDays, wibNow } from '../utils/time.js'

const ok = (res, data) => res.json({ status: 'success', data })
const TZ = `'Asia/Jakarta'`

// Senin awal minggu ini (WIB).
function weekStart(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`)
  const dow = (d.getUTCDay() + 6) % 7 // Senin=0
  return addDays(ymd, -dow)
}
const addMonths = (ymd, n) => {
  const d = new Date(`${ymd.slice(0, 7)}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}

// Pendapatan = pesanan berstatus Selesai (sesuai teks kartu di Figma: "dari pesanan Selesai"), tanggal WIB saat selesai.
async function salesSeries(granularity, from, to) {
  const monthly = granularity === 'monthly'
  const unit = monthly ? 'month' : 'day'
  const fmt = monthly ? 'YYYY-MM' : 'YYYY-MM-DD'
  const step = monthly ? '1 month' : '1 day'
  const [series, perProduct] = await Promise.all([
    query(
      `WITH periods AS (SELECT generate_series(date_trunc('${unit}', $1::date), date_trunc('${unit}', $2::date), '${step}')::date AS p)
       SELECT to_char(periods.p, '${fmt}') AS period, count(o.id)::int AS orders, COALESCE(sum(o.total),0)::int AS revenue
         FROM periods LEFT JOIN orders o ON o.status = 'completed'
          AND date_trunc('${unit}', o.completed_at AT TIME ZONE ${TZ})::date = periods.p
        GROUP BY periods.p ORDER BY periods.p`, [from, to]),
    query(
      `SELECT to_char(date_trunc('${unit}', o.completed_at AT TIME ZONE ${TZ}), '${fmt}') AS period, i.name, sum(i.qty)::int AS qty
         FROM orders o JOIN order_items i ON i.order_id = o.id AND i.item_type <> 'addon'
        WHERE o.status = 'completed' AND (o.completed_at AT TIME ZONE ${TZ})::date BETWEEN $1::date AND $2::date
        GROUP BY 1, 2`, [from, to]),
  ])
  const best = new Map()
  for (const r of perProduct.rows) if (!best.has(r.period) || r.qty > best.get(r.period).qty) best.set(r.period, r)
  return series.rows.map((r) => ({ ...r, topProduct: best.get(r.period)?.name ?? null }))
}

async function topProducts({ from, to, limit }) {
  const params = []
  let range = ''
  if (from && to) { params.push(from, to); range = `AND (o.completed_at AT TIME ZONE ${TZ})::date BETWEEN $1::date AND $2::date` }
  params.push(limit)
  const { rows } = await query(
    `SELECT i.name, max(i.image) AS image, sum(i.qty)::int AS sold, sum(i.qty * i.price)::int AS revenue
       FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.status = 'completed' AND i.item_type <> 'addon' ${range}
      GROUP BY i.name ORDER BY sold DESC, revenue DESC LIMIT $${params.length}`, params)
  return rows
}

export const overview = asyncHandler(async (_req, res) => {
  await sweepOrders()
  const { date } = wibNow()
  const ws = weekStart(date)
  const [cards, recent, tops, weekly, monthly, lowProducts, lowInventory, settings] = await Promise.all([
    query(`SELECT (SELECT count(*) FROM orders)::int AS total_orders,
                  (SELECT count(*) FROM orders WHERE status = 'awaiting_verification')::int AS awaiting,
                  (SELECT COALESCE(sum(total),0) FROM orders WHERE status = 'completed')::int AS revenue,
                  (SELECT count(*) FROM products)::int AS total_products,
                  (SELECT count(*) FROM products WHERE stock > 0 AND stock <= min_stock)::int AS low,
                  (SELECT count(*) FROM products WHERE stock = 0)::int AS out`),
    query(`SELECT o.*, u.name AS customer_name, u.email FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.created_at DESC LIMIT 4`),
    topProducts({ limit: 3 }),
    salesSeries('daily', ws, addDays(ws, 6)),
    salesSeries('monthly', addMonths(date, -3), date),
    query(`SELECT id, name, image, stock, min_stock FROM products WHERE stock <= min_stock ORDER BY stock ASC, name LIMIT 10`),
    query(`SELECT id, name, image, stock, min_stock FROM inventory_items WHERE active AND stock <= min_stock ORDER BY stock ASC, name LIMIT 10`),
    getSettings(),
  ])
  const c = cards.rows[0]
  const ids = recent.rows.map((r) => r.id)
  const items = ids.length ? (await query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [ids])).rows : []
  const low = [
    ...lowProducts.rows.map((r) => ({ type: 'product', ...r })),
    ...lowInventory.rows.map((r) => ({ type: 'inventory', ...r })),
  ].sort((a, b) => a.stock - b.stock).slice(0, 8)

  ok(res, {
    today: date,
    cutoffHour: settings.cutoff_hour,
    cards: { totalOrders: c.total_orders, awaitingVerification: c.awaiting, totalRevenue: c.revenue, totalProducts: c.total_products, lowStockProducts: c.low, outOfStockProducts: c.out },
    recentOrders: recent.rows.map((o) => ({ ...toOrderCard(o, items.filter((i) => i.order_id === o.id)), customer: { name: o.customer_name || o.recipient_name, email: o.email } })),
    topProducts: tops,
    salesRecap: { weekly: { from: ws, to: addDays(ws, 6), series: weekly }, monthly: { series: monthly } },
    lowStock: low.map((r) => ({ type: r.type, id: r.id, name: r.name, image: r.image, stock: r.stock, minStock: r.min_stock, status: r.stock === 0 ? 'out' : 'low' })),
  })
})

export const salesReport = asyncHandler(async (req, res) => {
  const { granularity } = req.validatedQuery
  const today = wibNow().date
  let { from, to } = req.validatedQuery
  if (!from || !to) {
    if (granularity === 'monthly') { from = addMonths(today, -5); to = today }
    else { from = weekStart(today); to = addDays(from, 6) }
  }
  const monthlyRange = granularity === 'monthly'
  const rangeStart = monthlyRange ? `${from.slice(0, 7)}-01` : from
  const rangeEnd = monthlyRange ? addDays(addMonths(to, 1), -1) : to

  const [series, tops, totals, failed] = await Promise.all([
    salesSeries(granularity, rangeStart, rangeEnd),
    topProducts({ from: rangeStart, to: rangeEnd, limit: 5 }),
    query(`SELECT count(*)::int AS orders, COALESCE(sum(total),0)::int AS revenue FROM orders
            WHERE status = 'completed' AND (completed_at AT TIME ZONE ${TZ})::date BETWEEN $1::date AND $2::date`, [rangeStart, rangeEnd]),
    query(`SELECT count(*)::int AS n FROM orders WHERE status IN ('rejected','expired')
            AND (created_at AT TIME ZONE ${TZ})::date BETWEEN $1::date AND $2::date`, [rangeStart, rangeEnd]),
  ])
  const t = totals.rows[0]
  ok(res, {
    granularity, from: rangeStart, to: rangeEnd,
    cards: { totalRevenue: t.revenue, completedOrders: t.orders, averageOrder: t.orders ? Math.round(t.revenue / t.orders) : 0, rejectedOrExpired: failed.rows[0].n },
    series, topProducts: tops,
  })
})
