import { query } from '../db/pool.js'
import { sendMail } from './mailer.js'
import { getTemplate, render, rupiah } from './templates.js'

export const STATUS_LABEL = {
  pending_payment: 'Menunggu Pembayaran',
  awaiting_verification: 'Menunggu Verifikasi',
  rejected: 'Ditolak',
  processing: 'Diproses',
  shipped: 'Dikirim',
  completed: 'Selesai',
  expired: 'Kedaluwarsa',
  cancelled: 'Dibatalkan',
}

// Label pelaku untuk riwayat status: "Maya Sari (pelanggan)", "Admin Ficlo (admin)", atau "sistem".
export const actorLabel = (u) => (u ? `${u.name || u.email} (${u.role === 'admin' ? 'admin' : 'pelanggan'})` : 'sistem')

// Catat riwayat status di dalam transaksi `db`.
export async function logStatus(db, order, status, note, actor) {
  await db.query('INSERT INTO order_status_logs (order_id, status, note, actor_id, actor_label) VALUES ($1,$2,$3,$4,$5)',
    [order.id, status, note ?? null, actor?.id ?? null, actorLabel(actor)])
}

// Notifikasi lonceng. kind: order | payment | stock | system
export async function bell(db, userId, orderId, title, body, kind = 'order') {
  await db.query('INSERT INTO notifications (user_id, order_id, title, body, kind) VALUES ($1,$2,$3,$4,$5)', [userId, orderId ?? null, title, body, kind])
}

export async function notifyAdmins(db, orderId, title, body, kind = 'order') {
  await db.query(
    `INSERT INTO notifications (user_id, order_id, title, body, kind)
     SELECT id, $1, $2, $3, $4 FROM users WHERE role = 'admin'`, [orderId ?? null, title, body, kind])
}

export async function notifyStockAlerts(db, alerts, copy) {
  for (const a of alerts) {
    const { title, body } = copy(a)
    await notifyAdmins(db, null, title, body, 'stock')
  }
}

// Nama untuk sapaan email: nama akun -> nama penerima -> bagian depan email.
const customerName = (u, o) => u.name || o.recipient_name || u.email.split('@')[0]

/**
 * Kirim email dari template (bisa dimatikan admin). Kegagalan email tidak boleh menggagalkan aksi utama.
 * extra: { alasan, catatan_kurir }
 */
export async function emailFromTemplate(order, key, extra = {}, attachments) {
  try {
    const t = await getTemplate(key)
    if (!t || !t.enabled) return false
    const { rows } = await query('SELECT email, name FROM users WHERE id = $1', [order.user_id])
    const u = rows[0]
    if (!u) return false
    const vars = {
      nama_pelanggan: customerName(u, order),
      nomor_pesanan: order.order_number,
      total: rupiah(order.total),
      alasan: extra.alasan ?? '',
      catatan_kurir: extra.catatan_kurir ? `Catatan kurir: ${extra.catatan_kurir}` : '',
    }
    const subject = render(t.subject, vars)
    const body = render(t.body, vars)
    const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    await sendMail({
      to: u.email, subject, text: `${body}\n\nby.Ficlo Florist`,
      html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px"><h2 style="color:#4A5034;margin:0 0 12px">by.Ficlo Florist</h2><h3 style="margin:0 0 8px">${esc(subject)}</h3><p style="white-space:pre-line">${esc(body)}</p></div>`,
      attachments,
    })
    return true
  } catch (err) {
    console.error(`[mail] gagal kirim email "${key}":`, err.message)
    return false
  }
}
