import multer from 'multer'
import { AppError } from '../utils/AppError.js'

// Cek isi file (magic bytes), bukan hanya ekstensi/Content-Type yang bisa dipalsukan.
export function sniffMime(buf) {
  if (buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf'
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

export const MAX_PROOF_BYTES = 5 * 1024 * 1024

// field: nama field form-data, allowed: daftar mime yang diterima, maxBytes: batas ukuran
export const singleFile = (field, allowed, maxBytes, label) => {
  const m = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxBytes, files: 1 } }).single(field)
  return (req, res, next) =>
    m(req, res, (err) => {
      if (err) return next(err)
      const fail = (message) => next(new AppError(message, 400, { code: 'INVALID_FILE', errors: [{ field, message }] }))
      if (!req.file) return fail(`Please choose a ${label} file.`)
      const mime = sniffMime(req.file.buffer)
      if (!mime || !allowed.includes(mime)) return fail(`Unsupported file type. Allowed: ${allowed.map((a) => a.split('/')[1].toUpperCase()).join(', ')}.`)
      req.file.mime = mime
      next()
    })
}
