import { query } from '../db/pool.js'
import { sendOrderEmail } from './mailer.js'

const COPY = {
  pending_payment: (o) => ({ title: 'Order placed', body: `Order ${o.order_number} is waiting for your payment.` }),
  awaiting_verification: (o) => ({ title: 'Payment proof received', body: `We received your proof for order ${o.order_number}. Our admin will verify it shortly.` }),
  payment_rejected: (o, reason) => ({ title: 'Payment proof rejected', body: `Your payment proof for order ${o.order_number} was rejected${reason ? `: ${reason}` : ''}. Please upload a new proof.` }),
  processing: (o) => ({ title: 'Payment verified', body: `Order ${o.order_number} is confirmed and being prepared. Your receipt is ready.` }),
  ready: (o) => ({ title: 'Order ready', body: `Order ${o.order_number} is ready.` }),
  completed: (o) => ({ title: 'Order completed', body: `Order ${o.order_number} is complete. Thank you for choosing by.Ficlo!` }),
  expired: (o) => ({ title: 'Order expired', body: `Order ${o.order_number} expired because payment was not received in time.` }),
  cancelled: (o) => ({ title: 'Order cancelled', body: `Order ${o.order_number} was cancelled.` }),
}

export const statusCopy = (status, order, reason) => COPY[status](order, reason)

// Catat log status + notifikasi lonceng di dalam transaksi `db`. Email dikirim terpisah setelah commit.
export async function recordStatus(db, order, status, { note, reason, actorId } = {}) {
  await db.query('INSERT INTO order_status_logs (order_id, status, note, actor_id) VALUES ($1,$2,$3,$4)', [
    order.id, status, note ?? reason ?? null, actorId ?? null,
  ])
  const { title, body } = statusCopy(status, order, reason)
  await db.query('INSERT INTO notifications (user_id, order_id, title, body) VALUES ($1,$2,$3,$4)', [order.user_id, order.id, title, body])
  return { title, body }
}

export async function emailCustomer(order, status, { reason, attachments } = {}) {
  const { rows } = await query('SELECT email FROM users WHERE id = $1', [order.user_id])
  if (!rows[0]) return false
  const { title, body } = statusCopy(status, order, reason)
  return sendOrderEmail({ to: rows[0].email, title, body, attachments })
}

// Beri tahu semua admin (lonceng) bila ada pesanan baru / bukti bayar masuk.
export async function notifyAdmins(db, order, title, body) {
  await db.query(
    `INSERT INTO notifications (user_id, order_id, title, body)
     SELECT id, $1, $2, $3 FROM users WHERE role = 'admin'`,
    [order.id, title, body]
  )
}
