import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { attachPaymentProof, cancelOrder, createOrder, hydrateOrder, previewOrder, sweepOrders, toOrderCard } from '../services/orders.js'
import { buildReceipt, receiptData } from '../services/receipt.js'
import { sendMail } from '../services/mailer.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = () => new AppError('Pesanan tidak ditemukan.', 404, { code: 'ORDER_NOT_FOUND' })

export const preview = asyncHandler(async (req, res) => ok(res, await previewOrder(req.user, req.body)))

export const create = asyncHandler(async (req, res) => {
  const order = await createOrder(req.user, req.body)
  ok(res, await hydrateOrder(order), 201)
})

export const listMine = asyncHandler(async (req, res) => {
  await sweepOrders()
  const q = req.validatedQuery
  const statuses = (q.status ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const params = [req.user.id]
  let where = 'WHERE user_id = $1'
  if (statuses.length) { params.push(statuses); where += ` AND status = ANY($${params.length}::text[])` }
  params.push(q.limit, (q.page - 1) * q.limit)
  const [rows, count] = await Promise.all([
    query(`SELECT * FROM orders ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params),
    query(`SELECT count(*)::int AS total FROM orders ${where}`, params.slice(0, params.length - 2)),
  ])
  const ids = rows.rows.map((r) => r.id)
  const items = ids.length ? (await query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [ids])).rows : []
  ok(res, {
    items: rows.rows.map((o) => toOrderCard(o, items.filter((i) => i.order_id === o.id))),
    total: count.rows[0].total, page: q.page, pageSize: q.limit,
  })
})

// Pemilik pesanan atau admin saja; selain itu tampil sebagai "tidak ditemukan".
async function loadOwned(req) {
  await sweepOrders()
  const { rows } = await query('SELECT * FROM orders WHERE id = $1', [req.params.id])
  const o = rows[0]
  if (!o || (req.user.role !== 'admin' && o.user_id !== req.user.id)) throw notFound()
  return o
}

export const getOne = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await loadOwned(req), { admin: req.user.role === 'admin' })))

// Dipakai chatbot: cek status dengan nomor pesanan, hanya milik sendiri.
export const lookupByNumber = asyncHandler(async (req, res) => {
  await sweepOrders()
  const { rows } = await query('SELECT * FROM orders WHERE order_number = $1 AND user_id = $2', [req.params.number.toUpperCase(), req.user.id])
  if (!rows[0]) throw new AppError('Nomor pesanan tidak ditemukan di akunmu.', 404, { code: 'ORDER_NOT_FOUND' })
  ok(res, await hydrateOrder(rows[0]))
})

export const uploadProof = asyncHandler(async (req, res) => {
  const order = await attachPaymentProof(req.user, req.params.id, req.file, req.body)
  ok(res, await hydrateOrder(order))
})

export const getProof = asyncHandler(async (req, res) => {
  const o = await loadOwned(req)
  const { rows } = await query(
    `SELECT f.mime, f.data, p.original_name FROM payments p JOIN files f ON f.id = p.file_id
      WHERE p.order_id = $1 ORDER BY p.created_at DESC LIMIT 1`, [o.id])
  if (!rows[0]) throw new AppError('Belum ada bukti pembayaran yang diunggah.', 404, { code: 'PROOF_NOT_FOUND' })
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' }).send(rows[0].data)
})

export const cancel = asyncHandler(async (req, res) => {
  const o = await loadOwned(req)
  ok(res, await hydrateOrder(await cancelOrder(req.user, o.id)))
})

const requireReceipt = async (req) => {
  const o = await loadOwned(req)
  if (!o.receipt_issued_at) {
    throw new AppError('Struk digital tersedia setelah pembayaranmu diverifikasi.', 409, { code: 'RECEIPT_NOT_AVAILABLE' })
  }
  return o
}

export const receiptJson = asyncHandler(async (req, res) => {
  const o = await requireReceipt(req)
  ok(res, (await receiptData(o.id)).receipt)
})

export const receiptPdf = asyncHandler(async (req, res) => {
  const o = await requireReceipt(req)
  const r = await buildReceipt(o.id)
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${r.filename}"`,
    'Cache-Control': 'private, no-store',
  }).send(r.buffer)
})

export const emailReceipt = asyncHandler(async (req, res) => {
  const o = await requireReceipt(req)
  const r = await buildReceipt(o.id)
  const { rows } = await query('SELECT email FROM users WHERE id = $1', [o.user_id])
  try {
    await sendMail({
      to: rows[0].email,
      subject: `Struk digital ${r.receipt.receiptNumber} | by.Ficlo`,
      text: `Halo, struk digital untuk pesanan ${r.receipt.receiptNumber} terlampir.\n\nby.Ficlo Florist`,
      attachments: [{ filename: r.filename, content: r.buffer }],
    })
  } catch (err) {
    console.error('[mail] gagal kirim struk:', err.message)
    throw new AppError('Struk belum bisa dikirim ke email saat ini. Kamu masih bisa mengunduhnya.', 502, { code: 'EMAIL_FAILED' })
  }
  res.json({ status: 'success', message: 'Struk berhasil dikirim ke email pelanggan.' })
})
