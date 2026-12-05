import { AppError } from '../utils/AppError.js'

// Validasi dengan Joi. Format error mengikuti kontrak: errors: [{ field, message }]
export const validate = (schema, source = 'body') => (req, _res, next) => {
  const { value, error } = schema.validate(req[source], {
    abortEarly: false,
    stripUnknown: true,
    convert: true,
  })
  if (error) {
    const errors = error.details.map((d) => ({
      field: d.path.join('.'),
      message: d.message.replace(/"/g, ''),
    }))
    // Halaman auth di FE berbahasa Inggris; modul lain (pesanan, admin, game, dll.) mengikuti Figma berbahasa Indonesia.
    const message = req.baseUrl.startsWith('/api/v1/auth') ? 'Please check the highlighted fields.' : 'Periksa kembali kolom yang ditandai.'
    return next(new AppError(message, 400, { code: 'VALIDATION_ERROR', errors }))
  }
  if (source === 'query') {
    // Express 5: req.query read-only, simpan hasil di req.validatedQuery
    req.validatedQuery = value
  } else {
    req[source] = value
  }
  next()
}
