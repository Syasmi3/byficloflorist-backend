import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'

const toNotif = (n) => ({ id: n.id, orderId: n.order_id, title: n.title, body: n.body, read: Boolean(n.read_at), createdAt: n.created_at })

export const list = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [req.user.id])
  const unread = (await query('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [req.user.id])).rows[0].n
  res.json({ status: 'success', data: { items: rows.map(toNotif), unread } })
})

export const markRead = asyncHandler(async (req, res) => {
  const { rowCount } = await query('UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])
  if (!rowCount) throw new AppError('Notification not found.', 404, { code: 'NOT_FOUND' })
  res.json({ status: 'success', message: 'Marked as read.' })
})

export const markAllRead = asyncHandler(async (req, res) => {
  await query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id])
  res.json({ status: 'success', message: 'All notifications marked as read.' })
})
