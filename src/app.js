import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import { env } from './config/env.js'
import authRoutes from './routes/auth.js'
import productRoutes from './routes/products.js'
import { errorHandler, notFound } from './middleware/errorHandler.js'
import { AppError } from './utils/AppError.js'

const app = express()

app.set('trust proxy', 1) // di belakang proxy (Render/Railway/Vercel) agar rate-limit membaca IP asli
app.use(helmet())
app.use(
  cors({
    origin(origin, cb) {
      // tanpa Origin (curl, health check) diizinkan; browser harus terdaftar di CORS_ORIGINS
      if (!origin || env.corsOrigins.includes(origin)) return cb(null, true)
      cb(new AppError('Origin not allowed.', 403, { code: 'CORS_FORBIDDEN' }))
    },
  })
)
app.use(express.json({ limit: '100kb' }))
if (!env.isProd) app.use(morgan('dev'))

app.get('/', (_req, res) => res.json({ status: 'success', message: 'by.Ficlo Florist API' }))
app.get('/health', (_req, res) => res.json({ status: 'ok' }))

app.use('/api/v1/auth', authRoutes)
app.use('/api/v1/products', productRoutes)

app.use(notFound)
app.use(errorHandler)

export default app
