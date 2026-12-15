import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'

export const requireAuth = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) throw new AppError('Please sign in first.', 401, { code: 'UNAUTHENTICATED' })

  let payload
  try {
    payload = jwt.verify(token, env.jwtSecret)
  } catch {
    throw new AppError('Your session has expired. Please sign in again.', 401, { code: 'TOKEN_INVALID' })
  }
  if (payload.typ !== 'access') throw new AppError('Invalid token.', 401, { code: 'TOKEN_INVALID' })

  const { rows } = await query('SELECT id, email, role, name, phone, avatar FROM users WHERE id = $1 AND verified = TRUE', [payload.sub])
  if (!rows[0]) throw new AppError('Account not found.', 401, { code: 'TOKEN_INVALID' })
  req.user = rows[0]
  next()
})

// Dipakai nanti untuk endpoint admin: router.use(requireAuth, requireRole('admin'))
export const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return next(new AppError('You do not have access to this resource.', 403, { code: 'FORBIDDEN' }))
  }
  next()
}

// Login opsional: bila ada token valid -> req.user terisi, bila tidak -> lanjut sebagai tamu.
export const optionalAuth = (req, res, next) => {
  if (!(req.headers.authorization ?? '').startsWith('Bearer ')) return next()
  requireAuth(req, res, (err) => (err ? next() : next()))
}
