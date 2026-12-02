import { AppError } from '../utils/AppError.js'
import { env } from '../config/env.js'

export const notFound = (req, _res, next) =>
  next(new AppError(`Route ${req.method} ${req.originalUrl} not found.`, 404, { code: 'NOT_FOUND' }))

// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ status: 'fail', message: 'Invalid JSON body.', code: 'BAD_JSON' })
  }
  if (err.name === 'MulterError') {
    const tooBig = err.code === 'LIMIT_FILE_SIZE'
    return res.status(tooBig ? 413 : 400).json({
      status: 'fail',
      code: tooBig ? 'FILE_TOO_LARGE' : 'INVALID_FILE',
      message: tooBig ? 'File is too large.' : 'Invalid file upload.',
      errors: [{ field: err.field ?? 'file', message: tooBig ? 'File is too large.' : 'Invalid file upload.' }],
    })
  }
  if (err instanceof AppError) {
    return res.status(err.status).json({
      status: 'fail',
      message: err.message,
      ...(err.code && { code: err.code }),
      ...(err.errors && { errors: err.errors }),
    })
  }
  console.error(err)
  res.status(500).json({
    status: 'error',
    message: 'Something went wrong on our side. Please try again.',
    ...(!env.isProd && { detail: err.message }),
  })
}
