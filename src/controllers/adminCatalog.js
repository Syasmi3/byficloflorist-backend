import crypto from 'node:crypto'
import { query, withTx } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { PRODUCT_SELECT, toProduct, withVariants } from './products.js'
import { syncProductStock } from '../services/stock.js'
import { toAddOn } from '../services/settings.js'
import { INVENTORY_CATEGORIES } from '../validators/admin.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = (what) => new AppError(`${what} tidak ditemukan.`, 404, { code: 'NOT_FOUND' })
const absoluteUrl = (req, path) => `${process.env.PUBLIC_API_URL ?? `${req.protocol}://${req.get('host')}`}${path}`
const stockStatus = (stock, min) => (stock === 0 ? 'out' : stock <= min ? 'low' : 'available')

/* ================================================================ produk */

const productColumns = {
  name: 'name', category: 'category', ingredients: 'ingredients', description: 'description', price: 'price', originalPrice: 'original_price',
  image: 'image', flowerType: 'flower_type', occasion: 'occasion', color: 'color', recipient: 'recipient', stock: 'stock',
  minStock: 'min_stock', bestSeller: 'best_seller', active: 'active',
}
const nullable = new Set(['image', 'ingredients', 'description', 'originalPrice'])

const adminProduct = (r, variants) => ({ ...toProduct(r, variants), status: stockStatus(r.stock, r.min_stock) })

export const listProducts = asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const where = []
  const params = []
  const add = (v) => { params.push(v); return `$${params.length}` }
  if (q.q) { const p = add(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`); where.push(`(name ILIKE ${p} OR id ILIKE ${p})`) }
  if (q.category) where.push(`category = ${add(q.category)}`)
  if (q.status === 'hidden') where.push('NOT active')
  if (q.status === 'out') where.push('stock = 0')
  if (q.status === 'low') where.push('stock > 0 AND stock <= min_stock')
  if (q.status === 'available') where.push('stock > min_stock')
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const order = { newest: 'created_at DESC', 'price-asc': 'price ASC', 'price-desc': 'price DESC', 'name-asc': 'name ASC', 'stock-asc': 'stock ASC' }[q.sort]
  const countParams = [...params]
  const limitP = add(q.limit)
  const offsetP = add((q.page - 1) * q.limit)

  const [list, count, stats] = await Promise.all([
    query(`SELECT * FROM (${PRODUCT_SELECT}) t ${w} ORDER BY ${order}, sort_order DESC LIMIT ${limitP} OFFSET ${offsetP}`, params),
    query(`SELECT count(*)::int AS total FROM products ${w}`, countParams),
    query(`SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE stock > min_stock)::int AS available,
                  count(*) FILTER (WHERE stock > 0 AND stock <= min_stock)::int AS low,
                  count(*) FILTER (WHERE stock = 0)::int AS out FROM products`),
  ])
  const vm = await withVariants(list.rows)
  ok(res, {
    items: vm.map((p, i) => ({ ...p, status: stockStatus(list.rows[i].stock, list.rows[i].min_stock) })),
    total: count.rows[0].total, page: q.page, pageSize: q.limit,
    stats: stats.rows[0], // Total Produk, Tersedia, Stok Menipis, Stok Habis
  })
})

async function writeVariants(db, productId, variants) {
  await db.query('DELETE FROM product_variants WHERE product_id = $1', [productId])
  let i = 0
  for (const v of variants) {
    await db.query('INSERT INTO product_variants (product_id, key, label, stems, price, stock, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [productId, v.key, v.label, v.stems ?? null, v.price, v.stock, i++])
  }
  if (variants.length) await syncProductStock(db, productId)
}

const loadOne = async (id) => {
  const { rows } = await query(`${PRODUCT_SELECT} WHERE p.id = $1`, [id])
  if (!rows[0]) throw notFound('Produk')
  const [p] = await withVariants(rows)
  return { ...p, status: stockStatus(rows[0].stock, rows[0].min_stock) }
}

export const getProduct = asyncHandler(async (req, res) => ok(res, await loadOne(req.params.id)))

export const createProduct = asyncHandler(async (req, res) => {
  const b = req.body
  const id = b.id ?? `p-${crypto.randomBytes(4).toString('hex')}`
  try {
    await withTx(async (db) => {
      await db.query(
        `INSERT INTO products (id, name, category, ingredients, description, price, original_price, image, flower_type, occasion, color, recipient, stock, min_stock, best_seller, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [id, b.name, b.category, b.ingredients ?? null, b.description ?? null, b.price, b.originalPrice ?? null, b.image || null,
         b.flowerType, b.occasion, b.color, b.recipient, b.stock, b.minStock, b.bestSeller, b.active])
      if (b.variants?.length) await writeVariants(db, id, b.variants)
    })
  } catch (err) {
    if (err.code === '23505') throw new AppError('ID produk sudah dipakai.', 409, { code: 'DUPLICATE', errors: [{ field: 'id', message: 'ID produk sudah dipakai.' }] })
    throw err
  }
  ok(res, await loadOne(id), 201)
})

export const updateProduct = asyncHandler(async (req, res) => {
  const sets = []
  const params = [req.params.id]
  for (const [key, col] of Object.entries(productColumns)) {
    if (req.body[key] !== undefined) {
      params.push(nullable.has(key) ? req.body[key] || null : req.body[key])
      sets.push(`${col} = $${params.length}`)
    }
  }
  if (!sets.length && req.body.variants === undefined) throw new AppError('Tidak ada yang diubah.', 400, { code: 'VALIDATION_ERROR' })
  await withTx(async (db) => {
    if (sets.length) {
      const r = await db.query(`UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params)
      if (!r.rowCount) throw notFound('Produk')
    } else if (!(await db.query('SELECT 1 FROM products WHERE id = $1', [req.params.id])).rowCount) throw notFound('Produk')
    if (req.body.variants !== undefined) await writeVariants(db, req.params.id, req.body.variants)
  })
  ok(res, await loadOne(req.params.id))
})

export const deleteProduct = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM products WHERE id = $1', [req.params.id])
  if (!rowCount) throw notFound('Produk')
  res.json({ status: 'success', message: 'Produk dihapus dari katalog. Pesanan yang sudah masuk tidak terpengaruh.' })
})

// Tambah satu foto ke galeri (satu file per request, agar muat di batas body Vercel).
export const addProductImage = asyncHandler(async (req, res) => {
  const p = (await query('SELECT images, image FROM products WHERE id = $1', [req.params.id])).rows[0]
  if (!p) throw notFound('Produk')
  if ((p.images?.length ?? 0) >= 6) throw new AppError('Maksimal 6 foto per produk.', 400, { code: 'TOO_MANY_IMAGES' })
  const f = await query(`INSERT INTO files (kind, mime, size, data, owner_id) VALUES ('product_image',$1,$2,$3,$4) RETURNING id`,
    [req.file.mime, req.file.buffer.length, req.file.buffer, req.user.id])
  const url = absoluteUrl(req, `/api/v1/files/${f.rows[0].id}`)
  const images = [...(p.images ?? []), url]
  await query('UPDATE products SET images = $2::jsonb, image = COALESCE(NULLIF(image, \'\'), $3), updated_at = now() WHERE id = $1', [req.params.id, JSON.stringify(images), url])
  ok(res, await loadOne(req.params.id), 201)
})

// Hapus foto dari galeri (index 0 = foto utama). Foto pertama yang tersisa jadi foto utama.
export const removeProductImage = asyncHandler(async (req, res) => {
  const idx = Number(req.params.index)
  const p = (await query('SELECT images, image FROM products WHERE id = $1', [req.params.id])).rows[0]
  if (!p) throw notFound('Produk')
  const images = [...(p.images ?? [])]
  if (!Number.isInteger(idx) || idx < 0 || idx >= images.length) throw notFound('Foto')
  const [removed] = images.splice(idx, 1)
  await query('UPDATE products SET images = $2::jsonb, image = CASE WHEN image = $3 THEN $4 ELSE image END, updated_at = now() WHERE id = $1',
    [req.params.id, JSON.stringify(images), removed, images[0] ?? null])
  ok(res, await loadOne(req.params.id))
})

/* ============================================================== inventaris */

const LOCKED_SQL = `COALESCE((SELECT sum(i.qty) FROM order_items i JOIN orders o ON o.id = i.order_id
   WHERE i.item_type = 'inventory' AND i.ref_id = it.id::text AND o.stock_locked AND o.status IN ('pending_payment','awaiting_verification')), 0)::int`
const SOLD_SQL = `COALESCE((SELECT sum(i.qty) FROM order_items i JOIN orders o ON o.id = i.order_id
   WHERE i.item_type = 'inventory' AND i.ref_id = it.id::text AND o.status = 'completed'), 0)::int`

const toInventory = (r) => ({
  id: r.id, name: r.name, category: r.category, gameType: r.game_type, price: r.price, stock: r.stock, minStock: r.min_stock,
  locked: r.locked ?? 0, sold: r.sold ?? 0, image: r.image, assetKey: r.asset_key, active: r.active,
  status: stockStatus(r.stock, r.min_stock),
  // item habis otomatis disembunyikan dari game walau toggle aktif
  showInGame: r.active && r.stock > 0,
})

export const listInventory = asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const where = []
  const params = []
  const add = (v) => { params.push(v); return `$${params.length}` }
  if (q.q) { const p = add(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`); where.push(`(it.name ILIKE ${p} OR it.category ILIKE ${p})`) }
  if (q.status === 'out') where.push('it.stock = 0')
  if (q.status === 'low') where.push('it.stock > 0 AND it.stock <= it.min_stock')
  if (q.status === 'available') where.push('it.stock > it.min_stock')
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const countParams = [...params]
  const limitP = add(q.limit)
  const offsetP = add((q.page - 1) * q.limit)
  const [list, count, stats] = await Promise.all([
    query(`SELECT it.*, ${LOCKED_SQL} AS locked, ${SOLD_SQL} AS sold FROM inventory_items it ${w} ORDER BY it.category, it.name LIMIT ${limitP} OFFSET ${offsetP}`, params),
    query(`SELECT count(*)::int AS total FROM inventory_items it ${w}`, countParams),
    query(`SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE stock > min_stock)::int AS available,
                  count(*) FILTER (WHERE stock > 0 AND stock <= min_stock)::int AS low,
                  count(*) FILTER (WHERE stock = 0)::int AS out FROM inventory_items`),
  ])
  ok(res, { items: list.rows.map(toInventory), total: count.rows[0].total, page: q.page, pageSize: q.limit, stats: stats.rows[0], categories: Object.keys(INVENTORY_CATEGORIES) })
})

const loadInventory = async (id) => {
  const { rows } = await query(`SELECT it.*, ${LOCKED_SQL} AS locked, ${SOLD_SQL} AS sold FROM inventory_items it WHERE it.id = $1`, [id])
  if (!rows[0]) throw notFound('Item')
  return toInventory(rows[0])
}

export const createInventory = asyncHandler(async (req, res) => {
  const b = req.body
  const gameType = b.gameType ?? INVENTORY_CATEGORIES[b.category]
  try {
    const { rows } = await query(
      `INSERT INTO inventory_items (name, category, game_type, price, stock, min_stock, image, asset_key, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [b.name, b.category, gameType, b.price, b.stock, b.minStock, b.image || null, b.assetKey || null, b.active])
    ok(res, await loadInventory(rows[0].id), 201)
  } catch (err) {
    if (err.code === '23505') throw new AppError('Kunci aset sudah dipakai item lain.', 409, { code: 'DUPLICATE' })
    throw err
  }
})

const inventoryColumns = { name: 'name', category: 'category', gameType: 'game_type', price: 'price', stock: 'stock', minStock: 'min_stock', image: 'image', assetKey: 'asset_key', active: 'active' }

export const updateInventory = asyncHandler(async (req, res) => {
  const body = { ...req.body }
  if (body.category && body.gameType === undefined) body.gameType = INVENTORY_CATEGORIES[body.category]
  const sets = []
  const params = [req.params.id]
  for (const [key, col] of Object.entries(inventoryColumns)) {
    if (body[key] !== undefined) {
      params.push(['image', 'assetKey'].includes(key) ? body[key] || null : body[key])
      sets.push(`${col} = $${params.length}`)
    }
  }
  if (!sets.length) throw new AppError('Tidak ada yang diubah.', 400, { code: 'VALIDATION_ERROR' })
  const r = await query(`UPDATE inventory_items SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params)
  if (!r.rowCount) throw notFound('Item')
  ok(res, await loadInventory(req.params.id))
})

// Tombol − dan + di tabel inventaris.
export const adjustInventory = asyncHandler(async (req, res) => {
  const r = await query('UPDATE inventory_items SET stock = stock + $2, updated_at = now() WHERE id = $1 AND stock + $2 >= 0 RETURNING id', [req.params.id, req.body.delta])
  if (!r.rowCount) {
    if (!(await query('SELECT 1 FROM inventory_items WHERE id = $1', [req.params.id])).rowCount) throw notFound('Item')
    throw new AppError('Stok tidak boleh negatif.', 400, { code: 'VALIDATION_ERROR', errors: [{ field: 'delta', message: 'Stok tidak boleh negatif.' }] })
  }
  ok(res, await loadInventory(req.params.id))
})

export const deleteInventory = asyncHandler(async (req, res) => {
  const item = await loadInventory(req.params.id)
  if (item.locked > 0) {
    throw new AppError('Item yang sedang dikunci pesanan aktif tidak dapat dihapus.', 409, { code: 'ITEM_LOCKED' })
  }
  await query('DELETE FROM inventory_items WHERE id = $1', [req.params.id])
  res.json({ status: 'success', message: 'Item dihapus dari inventaris.' })
})

export const uploadInventoryImage = asyncHandler(async (req, res) => {
  await loadInventory(req.params.id)
  const f = await query(`INSERT INTO files (kind, mime, size, data, owner_id) VALUES ('inventory_image',$1,$2,$3,$4) RETURNING id`,
    [req.file.mime, req.file.buffer.length, req.file.buffer, req.user.id])
  await query('UPDATE inventory_items SET image = $2, updated_at = now() WHERE id = $1', [req.params.id, absoluteUrl(req, `/api/v1/files/${f.rows[0].id}`)])
  ok(res, await loadInventory(req.params.id))
})

/* ============================================================== tambahan */

export const listAddOns = asyncHandler(async (_req, res) => ok(res, { items: (await query('SELECT * FROM add_ons ORDER BY sort_order, id')).rows.map(toAddOn) }))
export const createAddOn = asyncHandler(async (req, res) => {
  const b = req.body
  const { rows } = await query('INSERT INTO add_ons (name, price, image, stock, active) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.name, b.price, b.image || null, b.stock ?? null, b.active])
  ok(res, toAddOn(rows[0]), 201)
})
export const updateAddOn = asyncHandler(async (req, res) => {
  const cols = { name: 'name', price: 'price', image: 'image', stock: 'stock', active: 'active' }
  const sets = []
  const params = [req.params.id]
  for (const [k, c] of Object.entries(cols)) if (req.body[k] !== undefined) { params.push(k === 'image' ? req.body[k] || null : req.body[k]); sets.push(`${c} = $${params.length}`) }
  const { rows } = await query(`UPDATE add_ons SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)
  if (!rows[0]) throw notFound('Tambahan')
  ok(res, toAddOn(rows[0]))
})
export const deleteAddOn = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM add_ons WHERE id = $1', [req.params.id])
  if (!rowCount) throw notFound('Tambahan')
  res.json({ status: 'success', message: 'Tambahan dihapus.' })
})
