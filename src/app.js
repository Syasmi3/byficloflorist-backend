import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import rateLimit from 'express-rate-limit'
import { env } from './config/env.js'
import authRoutes from './routes/auth.js'
import productRoutes from './routes/products.js'
import orderRoutes from './routes/orders.js'
import notificationRoutes from './routes/notifications.js'
import adminRoutes from './routes/admin.js'
import gameRoutes from './routes/game.js'
import shopRoutes from './routes/shop.js'
import miscRoutes from './routes/misc.js'
import { errorHandler, notFound } from './middleware/errorHandler.js'
import { AppError } from './utils/AppError.js'

const app = express()

app.set('trust proxy', 1) // di belakang proxy (Vercel/Render) agar rate-limit membaca IP asli

// Foto produk dimuat dari domain frontend lewat <img>, jadi CORP harus cross-origin.
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))

// CORS_ORIGINS boleh memakai wildcard, mis. https://byficlo-*.vercel.app (untuk URL preview Vercel).
const originRules = env.corsOrigins.map((o) => new RegExp(`^${o.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9-]+')}$`))
const originAllowed = (origin) => originRules.some((r) => r.test(origin))
app.use(
  cors({
    origin(origin, cb) {
      // tanpa Origin (curl, health check) diizinkan; browser harus terdaftar di CORS_ORIGINS
      if (!origin || originAllowed(origin)) return cb(null, true)
      cb(new AppError('Origin not allowed.', 403, { code: 'CORS_FORBIDDEN' }))
    },
  })
)
app.use(express.json({ limit: '100kb' }))
if (!env.isProd) app.use(morgan('dev'))

app.get('/', (_req, res) => res.json({ status: 'success', message: 'by.Ficlo Florist API' }))
app.get('/health', (_req, res) => res.json({ status: 'ok' }))

// Batas umum. Catatan: di serverless penghitung ini per-instance, jadi hanya pengaman kasar.
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { status: 'fail', code: 'RATE_LIMITED', message: 'Too many requests. Please try again in a few minutes.' },
}))

app.use('/api/v1/auth', authRoutes)
app.use('/api/v1/products', productRoutes)
app.use('/api/v1/orders', orderRoutes)
app.use('/api/v1/notifications', notificationRoutes)
app.use('/api/v1/admin', adminRoutes)
app.use('/api/v1/game', gameRoutes)
app.use('/api/v1', miscRoutes)
app.use('/api/v1', shopRoutes)

app.use(notFound)
app.use(errorHandler)

export default app
