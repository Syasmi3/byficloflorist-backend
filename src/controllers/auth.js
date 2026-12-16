import crypto from 'node:crypto'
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

// ---------------------------------------------------------------------------
// Login Google (OAuth 2.0, alur authorization code).
// 1. GET /auth/google            -> diarahkan ke halaman pilih akun Google
// 2. GET /auth/google/callback   -> tukar code, cek identitas, buat/temukan user,
//    lalu kembali ke FRONTEND_URL/auth/google/callback#token=<JWT>
// ---------------------------------------------------------------------------
const googleRedirectUri = (req) =>
  env.google.redirectUri || `${req.protocol}://${req.get('host')}/api/v1/auth/google/callback`

const backToSignIn = (res, reason) =>
  res.redirect(`${env.frontendUrl}/signin?google_error=${encodeURIComponent(reason)}`)

export const googleStart = (req, res) => {
  if (!env.google.clientId || !env.google.clientSecret) return backToSignIn(res, 'not_configured')
  const state = jwt.sign({ typ: 'gstate', n: crypto.randomBytes(8).toString('hex') }, env.jwtSecret, { expiresIn: '10m' })
  const params = new URLSearchParams({
    client_id: env.google.clientId,
    redirect_uri: googleRedirectUri(req),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  })
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`)
}

export const googleCallback = async (req, res) => {
  try {
    const { code, state, error } = req.query
    if (error) return backToSignIn(res, 'cancelled')
    if (!code || !state) return backToSignIn(res, 'invalid')

    const st = jwt.verify(String(state), env.jwtSecret)
    if (st.typ !== 'gstate') return backToSignIn(res, 'invalid')

    // Tukar authorization code dengan token Google.
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: env.google.clientId,
        client_secret: env.google.clientSecret,
        redirect_uri: googleRedirectUri(req),
        grant_type: 'authorization_code',
      }),
    })
    const tokens = await tokenRes.json()
    if (!tokenRes.ok || !tokens.id_token) {
      console.error('Google token exchange gagal:', tokens.error, tokens.error_description)
      return backToSignIn(res, 'exchange_failed')
    }

    // Google memeriksa tanda tangan id_token; kita cek tujuan, penerbit, dan email.
    const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`)
    const info = await infoRes.json()
    const issuerOk = ['accounts.google.com', 'https://accounts.google.com'].includes(info.iss)
    if (!infoRes.ok || info.aud !== env.google.clientId || !issuerOk) return backToSignIn(res, 'invalid')
    if (String(info.email_verified) !== 'true' || !info.email) return backToSignIn(res, 'email_unverified')

    const email = String(info.email).toLowerCase()
    let user = await findUser(email)
    if (user) {
      // Email sudah diverifikasi Google, jadi akun yang belum verifikasi OTP ikut aktif.
      const { rows } = await query(
        'UPDATE users SET verified = TRUE, name = COALESCE(name, $2), updated_at = now() WHERE id = $1 RETURNING *',
        [user.id, info.name || null]
      )
      user = rows[0]
    } else {
      // Akun baru dari Google: password acak (tetap bisa diatur lewat "Forgot password").
      const randomHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12)
      const { rows } = await query(
        'INSERT INTO users (email, password_hash, verified, name) VALUES ($1, $2, TRUE, $3) RETURNING *',
        [email, randomHash, info.name || null]
      )
      user = rows[0]
    }

    // Token dikirim lewat fragment (#) supaya tidak tercatat di log server.
    res.redirect(`${env.frontendUrl}/auth/google/callback#token=${encodeURIComponent(signAccessToken(user))}`)
  } catch (err) {
    console.error('Login Google gagal:', err.message)
    backToSignIn(res, 'failed')
  }
}
