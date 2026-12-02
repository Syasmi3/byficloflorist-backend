import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { query } from '../db/pool.js'

const rupiah = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`
// Font standar PDF hanya mengenal karakter Latin; karakter lain diganti '?' agar tidak error.
const safe = (t) => String(t).replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '?')
const GREEN = rgb(0.18, 0.42, 0.31)
const GRAY = rgb(0.4, 0.4, 0.4)

// Struk PDF dibuat saat diminta (tidak disimpan) -> aman untuk hosting serverless.
export async function buildReceipt(orderId) {
  const { rows } = await query(
    `SELECT o.*, u.email, u.name FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1`,
    [orderId]
  )
  const o = rows[0]
  const items = (await query('SELECT name, price, qty FROM order_items WHERE order_id = $1 ORDER BY id', [orderId])).rows

  const pdf = await PDFDocument.create()
  const page = pdf.addPage([420, 595])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const { width } = page.getSize()
  let y = 555
  const text = (t, x, size = 10, f = font, color = rgb(0, 0, 0)) => page.drawText(safe(t), { x, y, size, font: f, color })
  const right = (t, xr, size = 10, f = font) => page.drawText(safe(t), { x: xr - f.widthOfTextAtSize(safe(t), size), y, size, font: f })
  const clip = (t, max) => (t.length > max ? `${t.slice(0, max - 3)}...` : t)

  text('by.Ficlo Florist', 30, 18, bold, GREEN); y -= 16
  text('Digital Receipt', 30, 10, font, GRAY); y -= 28
  text(`Receipt No.   ${o.order_number}`, 30, 10, bold); y -= 14
  text(`Paid on          ${new Date(o.paid_at ?? o.receipt_issued_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`, 30); y -= 14
  text(`Customer       ${o.name || o.email}`, 30); y -= 14
  text(`Recipient       ${clip(o.recipient_name, 40)} (${o.recipient_phone})`, 30); y -= 14
  text(`Method           ${o.delivery_method === 'pickup' ? 'Self pick-up' : 'Delivery'}  |  Date: ${o.delivery_date}`, 30); y -= 14
  if (o.address) { text(`Address          ${clip(o.address, 60)}`, 30); y -= 14 }
  y -= 8
  page.drawLine({ start: { x: 30, y }, end: { x: width - 30, y }, thickness: 0.8, color: GRAY }); y -= 16
  text('Item', 30, 10, bold); text('Qty', 250, 10, bold); right('Price', 330, 10, bold); right('Total', width - 30, 10, bold); y -= 16
  for (const it of items) {
    text(clip(it.name, 36), 30); text(it.qty, 250); right(rupiah(it.price), 330); right(rupiah(it.price * it.qty), width - 30); y -= 14
  }
  y -= 4
  page.drawLine({ start: { x: 30, y }, end: { x: width - 30, y }, thickness: 0.8, color: GRAY }); y -= 16
  text('Subtotal', 250); right(rupiah(o.subtotal), width - 30); y -= 14
  text('Shipping', 250); right(rupiah(o.shipping_fee), width - 30); y -= 14
  text('Unique code', 250); right(rupiah(o.unique_code), width - 30); y -= 18
  text('TOTAL PAID', 250, 11, bold); right(rupiah(o.total), width - 30, 11, bold); y -= 40
  text('PAID', 30, 22, bold, GREEN); y -= 24
  text('Thank you for ordering from by.Ficlo Florist!', 30, 9, font, GRAY)

  return { filename: `${o.order_number}.pdf`, buffer: Buffer.from(await pdf.save()), order: o }
}
