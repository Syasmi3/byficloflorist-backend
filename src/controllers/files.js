import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'

// Hanya foto produk, gambar inventaris, dan foto profil yang publik. Bukti bayar TIDAK pernah lewat sini.
export const publicImage = asyncHandler(async (req, res) => {
  const { rows } = await query(`SELECT mime, data FROM files WHERE id = $1 AND kind IN ('product_image','inventory_image','avatar')`, [req.params.id])
  if (!rows[0]) throw new AppError('File tidak ditemukan.', 404, { code: 'NOT_FOUND' })
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'public, max-age=86400, immutable' }).send(rows[0].data)
})
