import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { consumeOtp, issueOtp } from '../services/otp.js'
import { sendOtpEmail } from '../services/mailer.js'

const publicUser = (u) => ({ id: u.id, email: u.email, role: u.role, name: u.name ?? null, phone: u.phone ?? null, avatar: u.avatar ?? null })

const signAccessToken = (user) =>
  jwt.sign({ typ: 'access' }, env.jwtSecret, { subject: user.id, expiresIn: env.jwtExpiresIn })

// Token reset: 15 menit, terikat ke email, dan memuat potongan hash password lama
// sehingga otomatis tidak berlaku lagi setelah password diganti (sekali pakai).
const signResetToken = (user) =>
  jwt.sign({ typ: 'reset', email: user.email, pwd: user.password_hash.slice(-12) }, env.jwtSecret, {
    subject: user.id,
    expiresIn: '15m',
  })

const findUser = async (email) =>
  (await query('SELECT * FROM users WHERE lower(email) = $1', [email])).rows[0]

const ok = (res, body, status = 200) => res.status(status).json({ status: 'success', ...body })

export const register = asyncHandler(async (req, res) => {
  const { email, password } = req.body
  const existing = await findUser(email)
  if (existing?.verified) {
    throw new AppError('This email is already registered. Please sign in.', 409, {
      code: 'EMAIL_TAKEN',
      errors: [{ field: 'email', message: 'This email is already registered.' }],
    })
  }

  const passwordHash = await bcrypt.hash(password, 12)
  if (existing) {
    // Akun belum terverifikasi: boleh daftar ulang (timpa password), kirim OTP baru.
    await query('UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1', [existing.id, passwordHash])
  } else {
    await query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [email, passwordHash])
  }

  const code = await issueOtp(email, 'register')
  await sendOtpEmail({ to: email, code, purpose: 'register' })
  ok(res, { message: 'Verification code sent.' }, 201)
})

export const verifyOtp = asyncHandler(async (req, res) => {
  const { email, otp, purpose } = req.body
  const user = await findUser(email)
  // Pesan sama dengan OTP salah supaya tidak membocorkan apakah email terdaftar.
  if (!user) throw new AppError('The code is incorrect or has expired.', 400, { code: 'OTP_INVALID' })

  await consumeOtp(email, purpose, otp)

  if (purpose === 'register') {
    await query('UPDATE users SET verified=TRUE, updated_at=now() WHERE id=$1', [user.id])
    return ok(res, { data: { token: signAccessToken(user), user: publicUser(user) } })
  }
  ok(res, { data: { resetToken: signResetToken(user) } })
})

export const resendOtp = asyncHandler(async (req, res) => {
  const { email, purpose } = req.body
  const user = await findUser(email)
  const eligible = user && (purpose === 'register' ? !user.verified : user.verified)
  if (eligible) {
    const code = await issueOtp(email, purpose)
    await sendOtpEmail({ to: email, code, purpose })
  }
  ok(res, { message: 'A new code has been sent.' })
})

export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body
  const user = await findUser(email)
  // Bandingkan hash walau user tidak ada, supaya waktu respons relatif sama.
  const hash = user?.password_hash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali'
  const match = await bcrypt.compare(password, hash)
  if (!user || !match) {
    throw new AppError('Incorrect email or password.', 401, { code: 'INVALID_CREDENTIALS' })
  }
  if (!user.verified) {
    throw new AppError('Please verify your email first. Sign up again to get a new code.', 403, {
      code: 'EMAIL_NOT_VERIFIED',
    })
  }
  ok(res, { data: { token: signAccessToken(user), user: publicUser(user) } })
})

// Login khusus halaman admin: akun non-admin ditolak 403 ("Akses ditolak").
export const adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body
  const user = await findUser(email)
  const hash = user?.password_hash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali'
  const match = await bcrypt.compare(password, hash)
  if (!user || !match) throw new AppError('Email atau kata sandi salah.', 401, { code: 'INVALID_CREDENTIALS' })
  if (!user.verified || user.role !== 'admin') throw new AppError('Akses ditolak. Halaman ini khusus admin.', 403, { code: 'FORBIDDEN' })
  ok(res, { data: { token: signAccessToken(user), user: publicUser(user) } })
})

export const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body
  const user = await findUser(email)
  if (user?.verified) {
    try {
      const code = await issueOtp(email, 'reset')
      await sendOtpEmail({ to: email, code, purpose: 'reset' })
    } catch (err) {
      // Cooldown tidak boleh membedakan respons (anti user-enumeration); error lain tetap dicatat.
      if (!(err instanceof AppError)) throw err
    }
  }
  ok(res, { message: 'If the email is registered, a code has been sent.' })
})

export const resetPassword = asyncHandler(async (req, res) => {
  const { email, resetToken, password } = req.body
  const expired = () => new AppError('Reset session expired. Please start again.', 400, { code: 'RESET_EXPIRED' })

  let payload
  try {
    payload = jwt.verify(resetToken, env.jwtSecret)
  } catch {
    throw expired()
  }
  const user = await findUser(email)
  if (
    payload.typ !== 'reset' ||
    !user ||
    payload.sub !== user.id ||
    payload.email !== user.email ||
    payload.pwd !== user.password_hash.slice(-12)
  ) {
    throw expired()
  }

  const passwordHash = await bcrypt.hash(password, 12)
  await query('UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1', [user.id, passwordHash])
  ok(res, { message: 'Password updated.' })
})

export const me = asyncHandler(async (req, res) => ok(res, { data: { user: publicUser(req.user) } }))

export const updateMe = asyncHandler(async (req, res) => {
  const { name, phone } = req.body
  const { rows } = await query(
    `UPDATE users SET name = CASE WHEN $2::boolean THEN $3 ELSE name END,
                      phone = CASE WHEN $4::boolean THEN $5 ELSE phone END, updated_at = now()
      WHERE id = $1 RETURNING id, email, role, name, phone, avatar`,
    [req.user.id, name !== undefined, name || null, phone !== undefined, phone || null]
  )
  ok(res, { data: { user: publicUser(rows[0]) } })
})

const absoluteUrl = (req, path) => `${process.env.PUBLIC_API_URL ?? `${req.protocol}://${req.get('host')}`}${path}`
const avatarFileId = (url) => url?.match(/\/files\/([0-9a-f-]{36})$/i)?.[1] ?? null

// Ganti foto profil: simpan file baru, pasang ke user, lalu hapus file lama.
export const uploadAvatar = asyncHandler(async (req, res) => {
  const old = avatarFileId(req.user.avatar)
  const f = await query(`INSERT INTO files (kind, mime, size, data, owner_id) VALUES ('avatar',$1,$2,$3,$4) RETURNING id`,
    [req.file.mime, req.file.buffer.length, req.file.buffer, req.user.id])
  const { rows } = await query(
    'UPDATE users SET avatar = $2, updated_at = now() WHERE id = $1 RETURNING id, email, role, name, phone, avatar',
    [req.user.id, absoluteUrl(req, `/api/v1/files/${f.rows[0].id}`)]
  )
  if (old) await query(`DELETE FROM files WHERE id = $1 AND kind = 'avatar' AND owner_id = $2`, [old, req.user.id])
  ok(res, { data: { user: publicUser(rows[0]) } })
})

export const removeAvatar = asyncHandler(async (req, res) => {
  const old = avatarFileId(req.user.avatar)
  const { rows } = await query(
    'UPDATE users SET avatar = NULL, updated_at = now() WHERE id = $1 RETURNING id, email, role, name, phone, avatar',
    [req.user.id]
  )
  if (old) await query(`DELETE FROM files WHERE id = $1 AND kind = 'avatar' AND owner_id = $2`, [old, req.user.id])
  ok(res, { data: { user: publicUser(rows[0]) } })
})

export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, password } = req.body
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id])
  if (!(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
    throw new AppError('Your current password is incorrect.', 400, {
      code: 'INVALID_CREDENTIALS', errors: [{ field: 'currentPassword', message: 'Your current password is incorrect.' }],
    })
  }
  await query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [req.user.id, await bcrypt.hash(password, 12)])
  ok(res, { message: 'Password updated.' })
})
