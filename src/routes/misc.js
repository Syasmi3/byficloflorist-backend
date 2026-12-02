import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { validate } from '../middleware/validate.js'
import { optionalAuth } from '../middleware/auth.js'
import { chatSchema, recommendSchema } from '../validators/app.js'
import * as chat from '../controllers/chat.js'
import * as rec from '../controllers/recommendations.js'
import * as files from '../controllers/files.js'
import { idParam } from '../validators/orders.js'

// Endpoint yang memanggil layanan AI/DS dibatasi lebih ketat (hemat kuota & cegah penyalahgunaan).
const aiLimiter = rateLimit({
  windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { status: 'fail', code: 'RATE_LIMITED', message: 'Too many requests. Please slow down a little.' },
})

const router = Router()
router.get('/faqs', chat.faqs)
router.post('/chat/message', aiLimiter, optionalAuth, validate(chatSchema), chat.message)
router.post('/recommendations', aiLimiter, optionalAuth, validate(recommendSchema), rec.recommend)
router.get('/files/:id', validate(idParam, 'params'), files.productImage)
export default router
