import Joi from 'joi'

// Aturan sama dengan frontend (utils/validators.js): min 8, ada huruf dan angka.
const email = Joi.string().trim().lowercase().max(254).email({ tlds: { allow: false } }).required()
  .messages({
    'string.empty': 'Email is required.',
    'any.required': 'Email is required.',
    'string.email': 'Please enter a valid email address.',
  })

const password = Joi.string().min(8).max(72).pattern(/[A-Za-z]/).pattern(/\d/).required()
  .messages({
    'string.empty': 'Password is required.',
    'any.required': 'Password is required.',
    'string.min': 'Password must be at least 8 characters.',
    'string.max': 'Password must be at most 72 characters.',
    'string.pattern.base': 'Password must include letters and numbers.',
  })

const otp = Joi.string().pattern(/^\d{5}$/).required().messages({
  'string.pattern.base': 'Please enter the 5-digit code.',
  'any.required': 'Please enter the 5-digit code.',
  'string.empty': 'Please enter the 5-digit code.',
})
const purpose = Joi.string().valid('register', 'reset').required()

export const registerSchema = Joi.object({ email, password })
export const verifyOtpSchema = Joi.object({ email, otp, purpose })
export const resendOtpSchema = Joi.object({ email, purpose })
export const loginSchema = Joi.object({
  email,
  // login tidak mengecek kompleksitas, cukup wajib diisi
  password: Joi.string().max(72).required().messages({
    'string.empty': 'Password is required.',
    'any.required': 'Password is required.',
  }),
})
export const forgotPasswordSchema = Joi.object({ email })
export const resetPasswordSchema = Joi.object({
  email,
  resetToken: Joi.string().required(),
  password,
})

export const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().max(72).required().messages({ 'string.empty': 'Current password is required.', 'any.required': 'Current password is required.' }),
  password,
})
