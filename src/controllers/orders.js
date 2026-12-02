import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { orderWindow } from '../utils/time.js'
import { getSettings, toSettings } from '../services/settings.js'
import { attachPaymentProof, cancelOrder, createOrder, expireOverdueOrders, hydrateOrder, toOrder } from '../services/orders.js'
import { buildReceipt } from '../services/receipt.js'
import { sendOrderEmail } from '../services/mailer.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = () => new AppError('Order not found.', 404, { code: 'ORDER_NOT_FOUND' })

// Info untuk form pemesanan: apakah sudah lewat cut-off, tanggal paling awal, ongkir, rekening.
export const checkoutInfo = asyncHandler(async (_req, res) => {
  const s = await getSettings()
  const win = orderWindow(s.cutoff_hour)
  ok(res, { ...toSettings(s), afterCutoff: win.afterCutoff, minDate: win.minDate, maxDate: win.maxDate })
})

export const create = asyncHandler(async (req, res) => {
  const input = req.body
  if (!input.items.length && !input.designId) {
    throw new AppError('Your order is empty.', 400, { code: 'VALIDATION_ERROR', errors: [{ field: 'items', message: 'Please add at least one item.' }] })
  }
  const order = await createOrder(req.user, input)
  ok(res, await hydrateOrder(order), 201)
})

export const listMine = asyncHandler(async (req, res) => {
  await expireOverdueOrders()
  const { rows } = await query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100', [req.user.id])
  const ids = rows.map((r) => r.id)
  const items = ids.length ? (await query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [ids])).rows : []
  ok(res, { items: rows.map((o) => toOrder(o, { items: items.filter((i) => i.order_id === o.id) })) })
})

// Pemilik pesanan atau admin saja; selain itu tampil sebagai "tidak ditemukan".
async function loadOwned(req) {
  await expireOverdueOrders()
  const { rows } = await query('SELECT * FROM orders WHERE id = $1', [req.params.id])
  const o = rows[0]
  if (!o || (req.user.role !== 'admin' && o.user_id !== req.user.id)) throw notFound()
  return o
}

export const getOne = asyncHandler(async (req, res) => ok(res, await hydrateOrder(await loadOwned(req), { admin: req.user.role === 'admin' })))

// Dipakai chatbot: cek status dengan nomor pesanan, hanya milik sendiri.
export const lookupByNumber = asyncHandler(async (req, res) => {
  await expireOverdueOrders()
  const { rows } = await query('SELECT * FROM orders WHERE order_number = $1 AND user_id = $2', [req.params.number.toUpperCase(), req.user.id])
  if (!rows[0]) throw new AppError('We could not find that order number under your account.', 404, { code: 'ORDER_NOT_FOUND' })
  ok(res, await hydrateOrder(rows[0]))
})

export const uploadProof = asyncHandler(async (req, res) => {
  const order = await attachPaymentProof(req.user, req.params.id, req.file)
  ok(res, await hydrateOrder(order))
})

export const getProof = asyncHandler(async (req, res) => {
  const o = await loadOwned(req)
  const { rows } = await query(
    `SELECT f.mime, f.data FROM payments p JOIN files f ON f.id = p.file_id WHERE p.order_id = $1 ORDER BY p.created_at DESC LIMIT 1`,
    [o.id]
  )
  if (!rows[0]) throw new AppError('No payment proof has been uploaded yet.', 404, { code: 'PROOF_NOT_FOUND' })
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' }).send(rows[0].data)
})

export const cancel = asyncHandler(async (req, res) => {
  const o = await loadOwned(req)
  const upd = await cancelOrder(req.user, o.id)
  ok(res, await hydrateOrder(upd))
})

const receiptOrFail = async (req) => {
  const o = await loadOwned(req)
  if (!o.receipt_issued_at) {
    throw new AppError('The receipt is available after your payment has been verified.', 409, { code: 'RECEIPT_NOT_AVAILABLE' })
  }
  return buildReceipt(o.id)
}

export const receipt = asyncHandler(async (req, res) => {
  const r = await receiptOrFail(req)
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${r.filename}"`,
    'Cache-Control': 'private, no-store',
  }).send(r.buffer)
})

export const emailReceipt = asyncHandler(async (req, res) => {
  const r = await receiptOrFail(req)
  const { rows } = await query('SELECT email FROM users WHERE id = $1', [r.order.user_id])
  const sent = await sendOrderEmail({
    to: rows[0].email,
    title: `Receipt ${r.order.order_number}`,
    body: `Your digital receipt for order ${r.order.order_number} is attached.`,
    attachments: [{ filename: r.filename, content: r.buffer }],
  })
  if (!sent) throw new AppError('We could not send the email right now. You can still download the receipt.', 502, { code: 'EMAIL_FAILED' })
  res.json({ status: 'success', message: 'Receipt sent to your email.' })
})
