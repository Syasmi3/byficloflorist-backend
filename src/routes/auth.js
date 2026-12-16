import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import * as c from '../controllers/auth.js'
import * as v from '../validators/auth.js'
import { updateMeSchema } from '../validators/app.js'
import { singleFile } from '../middleware/upload.js'

const router = Router()

// Batasi percobaan beruntun (brute force login / spam OTP).
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { status: 'fail', code: 'RATE_LIMITED', message: 'Too many attempts. Please try again in a few minutes.' },
})
router.use(authLimiter)

router.post('/register', validate(v.registerSchema), c.register)
router.post('/verify-otp', validate(v.verifyOtpSchema), c.verifyOtp)
router.post('/resend-otp', validate(v.resendOtpSchema), c.resendOtp)
router.post('/login', validate(v.loginSchema), c.login)
router.post('/admin/login', validate(v.loginSchema), c.adminLogin)
router.post('/forgot-password', validate(v.forgotPasswordSchema), c.forgotPassword)
router.post('/reset-password', validate(v.resetPasswordSchema), c.resetPassword)
router.get('/google', c.googleStart)
router.get('/google/callback', c.googleCallback)
router.get('/me', requireAuth, c.me)
router.patch('/me', requireAuth, validate(updateMeSchema), c.updateMe)
// Foto profil: JPG/PNG/WEBP maks. 2 MB (dicek dari isi file, bukan ekstensi).
router.post('/me/avatar', requireAuth, singleFile('avatar', ['image/jpeg', 'image/png', 'image/webp'], 2 * 1024 * 1024, 'foto profil'), c.uploadAvatar)
router.delete('/me/avatar', requireAuth, c.removeAvatar)
router.post('/change-password', requireAuth, validate(v.changePasswordSchema), c.changePassword)

export default router
