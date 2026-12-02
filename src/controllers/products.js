import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'

export const toProduct = (r) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  ingredients: r.ingredients,
  price: r.price,
  image: r.image,
  flowerType: r.flower_type,
  occasion: r.occasion,
  color: r.color,
  recipient: r.recipient,
  stock: r.stock,
  bestSeller: r.best_seller,
})

const ARRAY_COLUMNS = {
  flowerType: 'flower_type',
  occasion: 'occasion',
  color: 'color',
  recipient: 'recipient',
}

const ORDER = {
  default: 'sort_order ASC',
  'price-asc': 'price ASC, sort_order ASC',
  'price-desc': 'price DESC, sort_order ASC',
  'name-asc': 'name ASC, sort_order ASC',
}

// Hitungan per opsi filter dari SELURUH katalog (sama seperti facets di mock frontend).
async function loadFacets() {
  const { rows } = await query(`
    SELECT 'category' AS grp, category AS val, count(*)::int AS n FROM products GROUP BY category
    UNION ALL SELECT 'flowerType', v, count(*)::int FROM products, unnest(flower_type) v GROUP BY v
    UNION ALL SELECT 'occasion',   v, count(*)::int FROM products, unnest(occasion) v GROUP BY v
    UNION ALL SELECT 'color',      v, count(*)::int FROM products, unnest(color) v GROUP BY v
    UNION ALL SELECT 'recipient',  v, count(*)::int FROM products, unnest(recipient) v GROUP BY v
    UNION ALL SELECT 'availability', CASE WHEN stock > 0 THEN 'in-stock' ELSE 'out-of-stock' END, count(*)::int
      FROM products GROUP BY 2
  `)
  const facets = { category: {}, flowerType: {}, occasion: {}, color: {}, recipient: {}, availability: {} }
  rows.forEach((r) => { facets[r.grp][r.val] = r.n })
  return facets
}

export const listProducts = asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const where = []
  const params = []
  const add = (value) => { params.push(value); return `$${params.length}` }

  if (q.category !== 'all') where.push(`category = ${add(q.category)}`)

  if (q.search) {
    // escape wildcard LIKE agar input "%" / "_" dianggap teks biasa
    const like = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`
    const p = add(like)
    where.push(`(name ILIKE ${p} OR COALESCE(ingredients,'') ILIKE ${p})`)
  }

  // Dalam satu grup = OR (overlap), antar grup = AND.
  for (const [key, column] of Object.entries(ARRAY_COLUMNS)) {
    if (q[key].length) where.push(`${column} && ${add(q[key])}::text[]`)
  }

  const wantIn = q.availability.includes('in-stock')
  const wantOut = q.availability.includes('out-of-stock')
  if (wantIn && !wantOut) where.push('stock > 0')
  if (wantOut && !wantIn) where.push('stock = 0')

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const offset = (q.page - 1) * q.limit

  const [list, count, facets] = await Promise.all([
    query(`SELECT * FROM products ${whereSql} ORDER BY ${ORDER[q.sort]} LIMIT ${add(q.limit)} OFFSET ${add(offset)}`, params),
    query(`SELECT count(*)::int AS total FROM products ${whereSql}`, params.slice(0, params.length - 2)),
    loadFacets(),
  ])

  res.json({
    status: 'success',
    data: {
      items: list.rows.map(toProduct),
      total: count.rows[0].total,
      page: q.page,
      pageSize: q.limit,
      facets,
    },
  })
})

export const getProduct = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM products WHERE id = $1', [req.params.id])
  if (!rows[0]) throw new AppError('Product not found.', 404, { code: 'PRODUCT_NOT_FOUND' })
  res.json({ status: 'success', data: toProduct(rows[0]) })
})
