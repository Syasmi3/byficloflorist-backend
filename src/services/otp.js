import crypto from 'node:crypto'
import { env } from '../config/env.js'
import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'

export const OTP_LENGTH = 5 // harus sama dengan OTP_LENGTH di frontend
const OTP_TTL_MIN = 10
const MAX_ATTEMPTS = 5
export const RESEND_COOLDOWN_SEC = 60

const hash = (email, purpose, code) =>
  crypto.createHmac('sha256', env.otpSecret).update(`${email}|${purpose}|${code}`).digest('hex')

const generateCode = () => String(crypto.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0')

export async function issueOtp(email, purpose) {
  const { rows } = await query(
    'SELECT EXTRACT(EPOCH FROM (now() - created_at)) AS age FROM otps WHERE email=$1 AND purpose=$2',
    [email, purpose]
  )
  if (rows[0] && Number(rows[0].age) < RESEND_COOLDOWN_SEC) {
    const wait = Math.ceil(RESEND_COOLDOWN_SEC - Number(rows[0].age))
    throw new AppError(`Please wait ${wait}s before requesting a new code.`, 429, { code: 'OTP_COOLDOWN' })
  }
  const code = generateCode()
  await query(
    `INSERT INTO otps (email, purpose, code_hash, expires_at, attempts, created_at)
     VALUES ($1,$2,$3, now() + ($4 || ' minutes')::interval, 0, now())
     ON CONFLICT (email, purpose) DO UPDATE
       SET code_hash=$3, expires_at=now() + ($4 || ' minutes')::interval, attempts=0, created_at=now()`,
    [email, purpose, hash(email, purpose, code), String(OTP_TTL_MIN)]
  )
  return code
}

// Melempar AppError bila salah/kedaluwarsa. OTP bersifat sekali pakai.
export async function consumeOtp(email, purpose, code) {
  const invalid = () => new AppError('The code is incorrect or has expired.', 400, { code: 'OTP_INVALID' })
  const { rows } = await query(
    'SELECT code_hash, attempts, expires_at < now() AS expired FROM otps WHERE email=$1 AND purpose=$2',
    [email, purpose]
  )
  const row = rows[0]
  if (!row || row.expired) throw invalid()
  if (row.attempts >= MAX_ATTEMPTS) {
    throw new AppError('Too many wrong attempts. Please request a new code.', 429, { code: 'OTP_LOCKED' })
  }

  const expected = Buffer.from(row.code_hash, 'hex')
  const actual = Buffer.from(hash(email, purpose, code), 'hex')
  if (!crypto.timingSafeEqual(expected, actual)) {
    await query('UPDATE otps SET attempts = attempts + 1 WHERE email=$1 AND purpose=$2', [email, purpose])
    throw invalid()
  }
  await query('DELETE FROM otps WHERE email=$1 AND purpose=$2', [email, purpose])
}
