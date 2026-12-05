import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings } from '../services/settings.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = () => new AppError('Desain tidak ditemukan.', 404, { code: 'NOT_FOUND' })

export const GAME_TYPES = [
  { gameType: 'main', label: 'Bunga utama' }, { gameType: 'fill', label: 'Pengisi' }, { gameType: 'leaf', label: 'Dedaunan' },
  { gameType: 'wrapping', label: 'Pembungkus' }, { gameType: 'paper', label: 'Kertas' }, { gameType: 'ribbon', label: 'Pita' }, { gameType: 'acc', label: 'Aksesoris' },
]

const toItem = (r) => ({
  id: r.id, name: r.name, category: r.category, gameType: r.game_type, price: r.price, stock: r.stock, image: r.image, assetKey: r.asset_key,
})

// Hanya item aktif dengan stok tersedia yang tampil di game (item habis otomatis hilang).
export const listItems = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT * FROM inventory_items WHERE active AND stock > 0 ORDER BY game_type, name')
  const s = await getSettings()
  ok(res, { items: rows.map(toItem), types: GAME_TYPES, assemblyFee: { amount: s.assembly_fee, enabled: s.assembly_fee_enabled } })
})

// Ringkasan "5 bunga · 2 filler · 1 wrap · 1 pita" seperti di kartu Custom Bouquet Tersimpan.
const GROUP = { main: 'bunga', fill: 'filler', leaf: 'filler', wrapping: 'wrap', paper: 'wrap', ribbon: 'pita', acc: 'aksesori' }
const GROUP_ORDER = ['bunga', 'filler', 'wrap', 'pita', 'aksesori']

async function hydrateDesign(d, settings) {
  const ids = d.items.map((i) => i.itemId)
  const { rows } = ids.length ? await query('SELECT * FROM inventory_items WHERE id = ANY($1::uuid[])', [ids]) : { rows: [] }
  const byId = new Map(rows.map((r) => [r.id, r]))
  const items = d.items.map((i) => {
    const inv = byId.get(i.itemId)
    return {
      itemId: i.itemId, qty: i.qty, name: inv?.name ?? 'Item tidak tersedia', gameType: inv?.game_type ?? null,
      price: inv?.price ?? 0, image: inv?.image ?? null, assetKey: inv?.asset_key ?? null,
      available: Boolean(inv && inv.active && inv.stock >= i.qty), stock: inv?.stock ?? 0,
    }
  })
  const counts = Object.fromEntries(GROUP_ORDER.map((g) => [g, 0]))
  for (const i of items) if (i.gameType) counts[GROUP[i.gameType]] += i.qty
  const price = items.reduce((s, i) => s + i.price * i.qty, 0)
  const assemblyFee = settings.assembly_fee_enabled ? settings.assembly_fee : 0
  const allAvailable = items.every((i) => i.available)
  return {
    id: d.id, name: d.name, createdAt: d.created_at, updatedAt: d.updated_at, thumbnail: d.thumbnail, layout: d.layout,
    items, counts, summary: GROUP_ORDER.filter((g) => counts[g]).map((g) => `${counts[g]} ${g}`).join(' · '),
    price, assemblyFee, total: price + assemblyFee,
    allAvailable, statusLabel: allAvailable ? 'Stok tersedia' : 'Stok belum tersedia',
  }
}

// Validasi: item harus ada & aktif, jumlah tidak boleh melebihi stok.
async function normalizeItems(items) {
  const merged = new Map()
  for (const i of items) merged.set(i.itemId, (merged.get(i.itemId) ?? 0) + i.qty)
  const { rows } = await query('SELECT * FROM inventory_items WHERE id = ANY($1::uuid[]) AND active', [[...merged.keys()]])
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const [itemId, qty] of merged) {
    const inv = byId.get(itemId)
    if (!inv) throw new AppError('Salah satu item sudah tidak tersedia.', 409, { code: 'ITEM_UNAVAILABLE', errors: [{ field: 'items', message: 'Salah satu item sudah tidak tersedia.' }] })
    if (qty > inv.stock) {
      const message = `Stok ${inv.name} tersisa ${inv.stock}.`
      throw new AppError(message, 409, { code: 'OUT_OF_STOCK', errors: [{ field: 'items', message }] })
    }
  }
  return [...merged].map(([itemId, qty]) => ({ itemId, qty }))
}

export const saveDesign = asyncHandler(async (req, res) => {
  const clean = await normalizeItems(req.body.items)
  const { rows } = await query(
    'INSERT INTO bouquet_designs (user_id, name, items, layout, thumbnail) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [req.user.id, req.body.name, JSON.stringify(clean), JSON.stringify(req.body.layout ?? {}), req.body.thumbnail || null])
  ok(res, await hydrateDesign(rows[0], await getSettings()), 201)
})

// Tombol "Edit" di Custom Bouquet Tersimpan: simpan ulang desain yang sama.
export const updateDesign = asyncHandler(async (req, res) => {
  const clean = await normalizeItems(req.body.items)
  const { rows } = await query(
    `UPDATE bouquet_designs SET name = $3, items = $4, layout = $5, thumbnail = COALESCE($6, thumbnail), updated_at = now()
      WHERE id = $1 AND user_id = $2 RETURNING *`,
    [req.params.id, req.user.id, req.body.name, JSON.stringify(clean), JSON.stringify(req.body.layout ?? {}), req.body.thumbnail || null])
  if (!rows[0]) throw notFound()
  ok(res, await hydrateDesign(rows[0], await getSettings()))
})

export const listDesigns = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM bouquet_designs WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50', [req.user.id])
  const s = await getSettings()
  ok(res, { items: await Promise.all(rows.map((d) => hydrateDesign(d, s))), total: rows.length })
})

export const getDesign = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM bouquet_designs WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])
  if (!rows[0]) throw notFound()
  ok(res, await hydrateDesign(rows[0], await getSettings()))
})

export const deleteDesign = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM bouquet_designs WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])
  if (!rowCount) throw notFound()
  res.json({ status: 'success', message: 'Desain dihapus.' })
})
