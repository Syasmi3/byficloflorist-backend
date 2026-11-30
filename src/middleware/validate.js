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
    return next(new AppError('Please check the highlighted fields.', 400, { code: 'VALIDATION_ERROR', errors }))
  }
  if (source === 'query') {
    // Express 5: req.query read-only, simpan hasil di req.validatedQuery
    req.validatedQuery = value
  } else {
    req[source] = value
  }
  next()
}
