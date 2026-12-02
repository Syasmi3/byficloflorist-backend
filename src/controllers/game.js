import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })

const toItem = (r) => ({ id: r.id, name: r.name, type: r.type, price: r.price, stock: r.stock, image: r.image, color: r.color })

// Hanya item aktif dengan stok tersedia yang tampil di game.
export const listItems = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT * FROM inventory_items WHERE active AND stock > 0 ORDER BY type, name')
  ok(res, { items: rows.map(toItem) })
})

// Hitung harga & ketersediaan terkini dari inventaris (harga tidak pernah dipercaya dari klien).
async function hydrateDesign(d) {
  const ids = d.items.map((i) => i.itemId)
  const { rows } = ids.length ? await query('SELECT * FROM inventory_items WHERE id = ANY($1::uuid[])', [ids]) : { rows: [] }
  const byId = new Map(rows.map((r) => [r.id, r]))
  const items = d.items.map((i) => {
    const inv = byId.get(i.itemId)
    return {
      itemId: i.itemId, qty: i.qty,
      name: inv?.name ?? 'Unavailable item', price: inv?.price ?? 0, image: inv?.image ?? null,
      available: Boolean(inv && inv.active && inv.stock >= i.qty),
      stock: inv?.stock ?? 0,
    }
  })
  return {
    id: d.id, name: d.name, createdAt: d.created_at, items,
    total: items.reduce((s, i) => s + i.price * i.qty, 0),
    allAvailable: items.every((i) => i.available),
  }
}

export const saveDesign = asyncHandler(async (req, res) => {
  const { name, items } = req.body
  const merged = new Map()
  for (const i of items) merged.set(i.itemId, (merged.get(i.itemId) ?? 0) + i.qty)
  const { rows } = await query('SELECT * FROM inventory_items WHERE id = ANY($1::uuid[]) AND active', [[...merged.keys()]])
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const [itemId, qty] of merged) {
    const inv = byId.get(itemId)
    if (!inv) throw new AppError('One of the items is no longer available.', 409, { code: 'ITEM_UNAVAILABLE', errors: [{ field: 'items', message: 'One of the items is no longer available.' }] })
    if (qty > inv.stock) {
      const message = `Only ${inv.stock} of ${inv.name} left.`
      throw new AppError(message, 409, { code: 'OUT_OF_STOCK', errors: [{ field: 'items', message }] })
    }
  }
  const clean = [...merged].map(([itemId, qty]) => ({ itemId, qty }))
  const ins = await query('INSERT INTO bouquet_designs (user_id, name, items) VALUES ($1,$2,$3) RETURNING *', [req.user.id, name, JSON.stringify(clean)])
  ok(res, await hydrateDesign(ins.rows[0]), 201)
})

export const listDesigns = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM bouquet_designs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [req.user.id])
  ok(res, { items: await Promise.all(rows.map(hydrateDesign)) })
})

export const getDesign = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM bouquet_designs WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])
  if (!rows[0]) throw new AppError('Design not found.', 404, { code: 'NOT_FOUND' })
  ok(res, await hydrateDesign(rows[0]))
})

export const deleteDesign = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM bouquet_designs WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id])
  if (!rowCount) throw new AppError('Design not found.', 404, { code: 'NOT_FOUND' })
  res.json({ status: 'success', message: 'Design deleted.' })
})
