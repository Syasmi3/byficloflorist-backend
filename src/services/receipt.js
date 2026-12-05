import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { query } from '../db/pool.js'
import { toSummary } from './orders.js'

const rupiah = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`
// Font standar PDF hanya mengenal karakter Latin; karakter lain diganti '?' agar tidak error.
const safe = (t) => String(t).replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '?')
const GREEN = rgb(0.29, 0.31, 0.2) // #4A5034 (brand-green di desain)
const RASP = rgb(0.78, 0.23, 0.39) // #C73A63
const GRAY = rgb(0.4, 0.4, 0.4)

// Data struk (dipakai halaman "Struk Digital" di FE dan PDF-nya).
export async function receiptData(orderId) {
  const { rows } = await query(
    `SELECT o.*, u.email, u.name,
            (SELECT COALESCE(a.name, a.email) FROM payments p JOIN users a ON a.id = p.reviewed_by
              WHERE p.order_id = o.id AND p.status = 'verified' ORDER BY p.reviewed_at DESC LIMIT 1) AS verified_by
       FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1`, [orderId])
  const o = rows[0]
  const items = (await query('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id', [orderId])).rows
  return {
    order: o,
    receipt: {
      receiptNumber: o.order_number,
      issuedAt: o.receipt_issued_at,
      customer: o.name || o.email,
      paymentMethod: 'Transfer BCA',
      verifiedBy: o.verified_by,
      status: 'LUNAS',
      items: items.map((i) => ({
        name: i.name, variantLabel: i.variant_label, color: i.color, qty: i.qty, price: i.price, subtotal: i.price * i.qty, type: i.item_type,
      })),
      summary: toSummary(o, items),
    },
  }
}

// Struk PDF dibuat saat diminta (tidak disimpan) -> aman untuk hosting serverless.
export async function buildReceipt(orderId) {
  const { order: o, receipt: r } = await receiptData(orderId)
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([420, 620])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const { width } = page.getSize()
  let y = 580
  const text = (t, x, size = 10, f = font, color = rgb(0, 0, 0)) => page.drawText(safe(t), { x, y, size, font: f, color })
  const right = (t, xr, size = 10, f = font) => page.drawText(safe(t), { x: xr - f.widthOfTextAtSize(safe(t), size), y, size, font: f })
  const clip = (t, max) => (String(t).length > max ? `${String(t).slice(0, max - 3)}...` : String(t))
  const line = () => page.drawLine({ start: { x: 30, y }, end: { x: width - 30, y }, thickness: 0.8, color: GRAY })

  text('by.ficlo', 30, 20, bold, RASP); right('LUNAS', width - 30, 12, bold); y -= 14
  text('Florist & Dekorasi - Cimanggis, Depok', 30, 9, font, GRAY); y -= 26
  text('STRUK DIGITAL', 30, 11, bold, GREEN); y -= 18
  const issued = new Date(r.issuedAt ?? o.paid_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
  const rows = [
    ['No. struk', r.receiptNumber], ['Tanggal terbit', `${issued} WIB`], ['Pelanggan', r.customer],
    ['Metode pembayaran', r.paymentMethod], ['Diverifikasi oleh', r.verifiedBy ?? '-'],
  ]
  for (const [k, v] of rows) { text(k, 30, 9, font, GRAY); text(clip(v, 50), 140, 9, bold); y -= 13 }
  y -= 6; line(); y -= 16
  text('Item', 30, 9, bold); text('Jml', 250, 9, bold); right('Harga', 335, 9, bold); right('Subtotal', width - 30, 9, bold); y -= 15
  for (const it of r.items) {
    const label = [it.name, it.variantLabel, it.color].filter(Boolean).join(' - ')
    text(clip(label, 38), 30, 9); text(it.qty, 252, 9); right(rupiah(it.price), 335, 9); right(rupiah(it.subtotal), width - 30, 9); y -= 13
  }
  y -= 4; line(); y -= 15
  const s = r.summary
  text('Subtotal', 230, 9); right(rupiah(s.subtotal), width - 30, 9); y -= 13
  if (s.addOnsTotal) { text('Tambahan', 230, 9); right(rupiah(s.addOnsTotal), width - 30, 9); y -= 13 }
  if (s.assemblyFee) { text('Jasa rangkai', 230, 9); right(rupiah(s.assemblyFee), width - 30, 9); y -= 13 }
  text(clip(`Ongkir (${[s.shipping.zoneName, s.shipping.area].filter(Boolean).join(' - ') || 'ambil sendiri'})`, 34), 230 - 60, 9); right(rupiah(s.shipping.fee), width - 30, 9); y -= 13
  text('Kode unik', 230, 9); right(rupiah(s.uniqueCode), width - 30, 9); y -= 8
  line(); y -= 16
  text('Total dibayar', 200, 11, bold); right(rupiah(s.total), width - 30, 11, bold); y -= 40
  text('Terima kasih telah memesan di by.ficlo.', 30, 9, font, GRAY); y -= 12
  text('Struk digital ini sah tanpa tanda tangan.', 30, 9, font, GRAY)

  return { filename: `${r.receiptNumber}.pdf`, buffer: Buffer.from(await pdf.save()), order: o, receipt: r }
}
