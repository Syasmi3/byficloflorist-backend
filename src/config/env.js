import 'dotenv/config'

const required = (name) => {
  const value = process.env[name]
  if (!value) throw new Error(`Environment variable ${name} wajib diisi (lihat .env.example)`)
  return value
}

const isProd = process.env.NODE_ENV === 'production'

export const env = {
  isProd,
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: required('DATABASE_URL'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  otpSecret: process.env.OTP_SECRET ?? required('JWT_SECRET'),
  // Boleh banyak origin, dipisah koma. Contoh: http://localhost:5173,https://byficlo.vercel.app
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // Login Google (OAuth). Kosong = tombol Google mengarah ke halaman sign in dengan pesan error.
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    // Contoh: https://byficloflorist-backend.vercel.app/api/v1/auth/google/callback
    // Kosong = dibentuk otomatis dari alamat request.
    redirectUri: process.env.GOOGLE_REDIRECT_URI ?? '',
  },
  // Alamat frontend tujuan setelah login Google, mis. https://byficloflorist.vercel.app
  frontendUrl: (process.env.FRONTEND_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
  smtp: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM ?? 'by.Ficlo Florist <no-reply@byficlo.local>',
  },
}

if (isProd && env.jwtSecret.length < 32) {
  throw new Error('JWT_SECRET minimal 32 karakter di production')
}
