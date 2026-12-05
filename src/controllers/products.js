import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'

export const CATEGORY_LABELS = {
  'hand-bouquet': 'Hand Bouquet',
  'bloom-box': 'Bloom Box',
  'vase-arrangement': 'Vase Arrangement',
  'graduation-bouquet': 'Buket Wisuda',
}
export const categoryLabel = (slug) => CATEGORY_LABELS[slug] ?? slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

// Pernyataan dasar: produk + rating rata-rata + jumlah ulasan + jumlah terjual (pesanan Selesai).
export const PRODUCT_SELECT = `
  SELECT p.*,
    COALESCE((SELECT round(avg(rating)::numeric, 1) FROM reviews r WHERE r.product_id = p.id), 0)::float AS rating_avg,
    (SELECT count(*) FROM reviews r WHERE r.product_id = p.id)::int AS rating_count,
    COALESCE((SELECT sum(i.qty) FROM order_items i JOIN orders o ON o.id = i.order_id
               WHERE i.item_type = 'product' AND i.ref_id = p.id AND o.status = 'completed'), 0)::int AS sold
  FROM products p`

const toVariant = (v) => ({ key: v.key, label: v.label, stems: v.stems, price: v.price, stock: v.stock })

export const toProduct = (r, variants = []) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  categoryLabel: categoryLabel(r.category),
  ingredients: r.ingredients,
  description: r.description,
  price: r.price,
  priceFrom: variants.length ? Math.min(...variants.map((v) => v.price)) : r.price,
  originalPrice: r.original_price,
  discountPercent: r.original_price && r.original_price > r.price ? Math.round((1 - r.price / r.original_price) * 100) : 0,
  image: r.image,
  images: r.images?.length ? r.images : r.image ? [r.image] : [],
  flowerType: r.flower_type,
  occasion: r.occasion,
  color: r.color,
  recipient: r.recipient,
  stock: r.stock,
  minStock: r.min_stock,
  active: r.active,
  bestSeller: r.best_seller,
  rating: { average: r.rating_avg ?? 0, count: r.rating_count ?? 0 },
  sold: r.sold ?? 0,
  variants: variants.map(toVariant),
})

export async function loadVariants(ids) {
  if (!ids.length) return new Map()
  const { rows } = await query('SELECT * FROM product_variants WHERE product_id = ANY($1::text[]) ORDER BY sort_order, id', [ids])
  const map = new Map()
  for (const v of rows) map.set(v.product_id, [...(map.get(v.product_id) ?? []), v])
  return map
}

export const withVariants = async (rows) => {
  const vm = await loadVariants(rows.map((r) => r.id))
  return rows.map((r) => toProduct(r, vm.get(r.id) ?? []))
}

const ARRAY_COLUMNS = { flowerType: 'flower_type', occasion: 'occasion', color: 'color', recipient: 'recipient' }

const ORDER = {
  default: 'sort_order ASC',
  newest: 'created_at DESC, sort_order ASC',
  popular: 'sold DESC, rating_count DESC, sort_order ASC',
  rating: 'rating_avg DESC, rating_count DESC, sort_order ASC',
  'price-asc': 'price ASC, sort_order ASC',
  'price-desc': 'price DESC, sort_order ASC',
  'name-asc': 'name ASC, sort_order ASC',
}

// Hitungan per opsi filter dari seluruh katalog yang tampil (produk aktif).
async function loadFacets() {
  const { rows } = await query(`
    SELECT 'category' AS grp, category AS val, count(*)::int AS n FROM products WHERE active GROUP BY category
    UNION ALL SELECT 'flowerType', v, count(*)::int FROM products, unnest(flower_type) v WHERE active GROUP BY v
    UNION ALL SELECT 'occasion',   v, count(*)::int FROM products, unnest(occasion) v WHERE active GROUP BY v
    UNION ALL SELECT 'color',      v, count(*)::int FROM products, unnest(color) v WHERE active GROUP BY v
    UNION ALL SELECT 'recipient',  v, count(*)::int FROM products, unnest(recipient) v WHERE active GROUP BY v
    UNION ALL SELECT 'size',       v.key, count(DISTINCT v.product_id)::int FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active GROUP BY v.key
    UNION ALL SELECT 'availability', CASE WHEN stock > 0 THEN 'in-stock' ELSE 'out-of-stock' END, count(*)::int
      FROM products WHERE active GROUP BY 2
  `)
  const facets = { category: {}, flowerType: {}, occasion: {}, color: {}, recipient: {}, size: {}, availability: {} }
  rows.forEach((r) => { facets[r.grp][r.val] = r.n })
  const pr = (await query('SELECT COALESCE(min(price),0)::int AS min, COALESCE(max(price),0)::int AS max FROM products WHERE active')).rows[0]
  return { ...facets, priceRange: pr }
}

export const listProducts = asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const where = ['p.active']
  const params = []
  const add = (value) => { params.push(value); return `$${params.length}` }

  const cats = q.category.filter((c) => c !== 'all')
  if (cats.length) where.push(`p.category = ANY(${add(cats)}::text[])`)

  if (q.search) {
    const like = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`
    const p = add(like)
    where.push(`(p.name ILIKE ${p} OR COALESCE(p.ingredients,'') ILIKE ${p})`)
  }

  // Dalam satu grup = OR (overlap), antar grup = AND.
  for (const [key, column] of Object.entries(ARRAY_COLUMNS)) {
    if (q[key].length) where.push(`p.${column} && ${add(q[key])}::text[]`)
  }
  if (q.size.length) where.push(`EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.key = ANY(${add(q.size)}::text[]))`)
  if (q.minPrice !== undefined || q.maxPrice !== undefined) {
    const lo = add(q.minPrice ?? 0)
    const hi = add(q.maxPrice ?? 2147483647)
    where.push(`(p.price BETWEEN ${lo} AND ${hi} OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.price BETWEEN ${lo} AND ${hi}))`)
  }

  const wantIn = q.availability.includes('in-stock')
  const wantOut = q.availability.includes('out-of-stock')
  if (wantIn && !wantOut) where.push('p.stock > 0')
  if (wantOut && !wantIn) where.push('p.stock = 0')

  const whereSql = `WHERE ${where.join(' AND ')}`
  const offset = (q.page - 1) * q.limit
  const countParams = [...params]
  const limitP = add(q.limit)
  const offsetP = add(offset)

  const [list, count, facets] = await Promise.all([
    query(`SELECT * FROM (${PRODUCT_SELECT} ${whereSql}) t ORDER BY ${ORDER[q.sort]} LIMIT ${limitP} OFFSET ${offsetP}`, params),
    query(`SELECT count(*)::int AS total FROM products p ${whereSql}`, countParams),
    loadFacets(),
  ])

  res.json({
    status: 'success',
    data: { items: await withVariants(list.rows), total: count.rows[0].total, page: q.page, pageSize: q.limit, facets },
  })
})

export const listCategories = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT category AS value, count(*)::int AS count FROM products WHERE active GROUP BY category ORDER BY count DESC')
  const merged = new Map(Object.keys(CATEGORY_LABELS).map((k) => [k, 0]))
  rows.forEach((r) => merged.set(r.value, r.count))
  res.json({ status: 'success', data: { items: [...merged].map(([value, count]) => ({ value, label: categoryLabel(value), count })) } })
})

export const getProduct = asyncHandler(async (req, res) => {
  const { rows } = await query(`${PRODUCT_SELECT} WHERE p.id = $1 AND p.active`, [req.params.id])
  if (!rows[0]) throw new AppError('Produk tidak ditemukan.', 404, { code: 'PRODUCT_NOT_FOUND' })
  const [item] = await withVariants(rows)

  // "Rekomendasi Bunga Lainnya": produk lain, kategori sama diutamakan.
  const rel = await query(
    `SELECT * FROM (${PRODUCT_SELECT} WHERE p.active AND p.id <> $1) t
      ORDER BY (category = $2) DESC, best_seller DESC, sort_order ASC LIMIT 4`, [req.params.id, rows[0].category])
  const wishlisted = req.user
    ? (await query('SELECT 1 FROM wishlist_items WHERE user_id = $1 AND product_id = $2', [req.user.id, req.params.id])).rowCount > 0
    : false
  res.json({ status: 'success', data: { ...item, wishlisted, related: await withVariants(rel.rows) } })
})

/* ------------------------------------------------------------- ulasan */

const reviewerName = (r) => r.name || r.email.split('@')[0]

export const listReviews = asyncHandler(async (req, res) => {
  const { page, limit } = req.validatedQuery
  const id = req.params.id
  const exists = await query('SELECT 1 FROM products WHERE id = $1', [id])
  if (!exists.rowCount) throw new AppError('Produk tidak ditemukan.', 404, { code: 'PRODUCT_NOT_FOUND' })

  const [dist, list] = await Promise.all([
    query('SELECT rating, count(*)::int AS n FROM reviews WHERE product_id = $1 GROUP BY rating', [id]),
    query(
      `SELECT r.*, u.name, u.email FROM reviews r JOIN users u ON u.id = r.user_id
        WHERE r.product_id = $1 ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`, [id, limit, (page - 1) * limit]),
  ])
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
  dist.rows.forEach((d) => { distribution[d.rating] = d.n })
  const count = Object.values(distribution).reduce((a, b) => a + b, 0)
  const average = count ? Math.round((Object.entries(distribution).reduce((s, [k, n]) => s + k * n, 0) / count) * 10) / 10 : 0

  let canReview = false
  if (req.user) canReview = Boolean(await findReviewableOrder(req.user.id, id))
  res.json({
    status: 'success',
    data: {
      summary: { average, count, distribution },
      items: list.rows.map((r) => ({
        id: r.id, name: reviewerName(r), rating: r.rating, comment: r.comment,
        variantLabel: r.variant_label, color: r.color, createdAt: r.created_at,
      })),
      page, pageSize: limit, canReview,
    },
  })
})

// Pesanan Selesai milik pelanggan yang berisi produk ini dan belum diulas.
async function findReviewableOrder(userId, productId) {
  const { rows } = await query(
    `SELECT o.id AS order_id, i.variant_label, i.color
       FROM orders o JOIN order_items i ON i.order_id = o.id AND i.item_type = 'product' AND i.ref_id = $2
      WHERE o.user_id = $1 AND o.status = 'completed'
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id AND r.product_id = $2 AND r.user_id = $1)
      ORDER BY o.completed_at DESC LIMIT 1`, [userId, productId])
  return rows[0] ?? null
}

export const createReview = asyncHandler(async (req, res) => {
  const target = await findReviewableOrder(req.user.id, req.params.id)
  if (!target) {
    throw new AppError('Kamu bisa mengulas produk ini setelah pesananmu selesai (dan satu ulasan per pesanan).', 403, { code: 'REVIEW_NOT_ALLOWED' })
  }
  const { rows } = await query(
    `INSERT INTO reviews (product_id, user_id, order_id, rating, comment, variant_label, color)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [req.params.id, req.user.id, target.order_id, req.body.rating, req.body.comment, target.variant_label, target.color])
  res.status(201).json({ status: 'success', data: { id: rows[0].id, rating: rows[0].rating, comment: rows[0].comment } })
})

/* ------------------------------------------------------------ wishlist */

export const listWishlist = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT * FROM (${PRODUCT_SELECT}) t WHERE id IN (SELECT product_id FROM wishlist_items WHERE user_id = $1) AND active
      ORDER BY (SELECT created_at FROM wishlist_items w WHERE w.user_id = $1 AND w.product_id = t.id) DESC`, [req.user.id])
  res.json({ status: 'success', data: { items: await withVariants(rows) } })
})

export const addWishlist = asyncHandler(async (req, res) => {
  const exists = await query('SELECT 1 FROM products WHERE id = $1 AND active', [req.params.productId])
  if (!exists.rowCount) throw new AppError('Produk tidak ditemukan.', 404, { code: 'PRODUCT_NOT_FOUND' })
  await query('INSERT INTO wishlist_items (user_id, product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, req.params.productId])
  res.status(201).json({ status: 'success', message: 'Ditambahkan ke favorit.' })
})

export const removeWishlist = asyncHandler(async (req, res) => {
  await query('DELETE FROM wishlist_items WHERE user_id = $1 AND product_id = $2', [req.user.id, req.params.productId])
  res.json({ status: 'success', message: 'Dihapus dari favorit.' })
})
