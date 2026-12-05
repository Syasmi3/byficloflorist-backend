import { AppError } from '../utils/AppError.js'

export const outOfStock = (name) =>
  new AppError(`Stok ${name} tidak mencukupi.`, 409, { code: 'OUT_OF_STOCK', errors: [{ field: 'items', message: `Stok ${name} tidak mencukupi.` }] })

// Hitung ulang stok produk dari total stok semua ukurannya (bila produk punya varian).
export async function syncProductStock(db, productId) {
  const { rows } = await db.query(
    `UPDATE products SET stock = (SELECT COALESCE(sum(stock),0) FROM product_variants WHERE product_id = $1), updated_at = now()
      WHERE id = $1 RETURNING stock, min_stock, name`, [productId])
  return rows[0]
}

// Peringatan hanya muncul saat stok MELEWATI ambang (bukan setiap kali stok berkurang).
export const crossing = (prev, now, min) => {
  if (now === 0 && prev > 0) return 'out'
  if (now <= min && prev > min) return 'low'
  return null
}

export function alertCopy(a) {
  return a.level === 'out'
    ? { title: 'Stok habis', body: `${a.name} sudah habis. Tombol pesan otomatis nonaktif.` }
    : { title: 'Stok menipis', body: `${a.name} tersisa ${a.stock} (min. ${a.min}).` }
}

/**
 * Kunci stok 1 baris produk (UPDATE bersyarat -> aman dari pesanan serentak).
 * Mengembalikan data harga/nama yang DIPAKAI sebagai snapshot di pesanan.
 */
export async function lockProduct(db, { productId, variantKey, qty }, alerts) {
  const p = (await db.query('SELECT * FROM products WHERE id = $1 AND active', [productId])).rows[0]
  if (!p) throw new AppError('Produk tidak ditemukan atau tidak tersedia.', 404, { code: 'PRODUCT_NOT_FOUND' })
  const variants = (await db.query('SELECT * FROM product_variants WHERE product_id = $1 ORDER BY sort_order, id', [productId])).rows

  if (variants.length) {
    if (!variantKey) throw new AppError(`Pilih ukuran untuk ${p.name}.`, 400, { code: 'VARIANT_REQUIRED', errors: [{ field: 'items', message: `Pilih ukuran untuk ${p.name}.` }] })
    const v = variants.find((x) => x.key === variantKey)
    if (!v) throw new AppError(`Ukuran ${variantKey} tidak tersedia untuk ${p.name}.`, 400, { code: 'VARIANT_NOT_FOUND' })
    const up = await db.query('UPDATE product_variants SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING id', [v.id, qty])
    if (!up.rowCount) throw outOfStock(`${p.name} (${v.label})`)
    const after = await syncProductStock(db, productId)
    const level = crossing(after.stock + qty, after.stock, after.min_stock)
    if (level) alerts.push({ level, name: p.name, stock: after.stock, min: after.min_stock })
    return { name: p.name, price: v.price, variantKey: v.key, variantLabel: v.label, image: p.image }
  }

  const up = await db.query(
    'UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1 AND stock >= $2 RETURNING stock, min_stock', [productId, qty])
  if (!up.rowCount) throw outOfStock(p.name)
  const { stock, min_stock: min } = up.rows[0]
  const level = crossing(stock + qty, stock, min)
  if (level) alerts.push({ level, name: p.name, stock, min })
  return { name: p.name, price: p.price, variantKey: null, variantLabel: null, image: p.image }
}

export async function lockInventory(db, { itemId, qty }, alerts) {
  const up = await db.query(
    'UPDATE inventory_items SET stock = stock - $2, updated_at = now() WHERE id = $1 AND active AND stock >= $2 RETURNING name, price, stock, min_stock, image',
    [itemId, qty])
  if (!up.rowCount) {
    const ex = await db.query('SELECT name FROM inventory_items WHERE id = $1', [itemId])
    throw outOfStock(ex.rows[0]?.name ?? 'item desain')
  }
  const r = up.rows[0]
  const level = crossing(r.stock + qty, r.stock, r.min_stock)
  if (level) alerts.push({ level, name: r.name, stock: r.stock, min: r.min_stock })
  return { name: r.name, price: r.price, image: r.image }
}

export async function lockAddOn(db, { addOnId, qty }) {
  const a = (await db.query('SELECT * FROM add_ons WHERE id = $1 AND active', [addOnId])).rows[0]
  if (!a) throw new AppError('Tambahan tidak ditemukan atau tidak tersedia.', 404, { code: 'ADDON_NOT_FOUND' })
  if (a.stock !== null) {
    const up = await db.query('UPDATE add_ons SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING id', [addOnId, qty])
    if (!up.rowCount) throw outOfStock(a.name)
  }
  return { name: a.name, price: a.price, image: a.image }
}

// Kembalikan stok semua baris dari pesanan yang stoknya masih terkunci (sekali saja per pesanan).
export async function releaseOrders(db, orderIds) {
  if (!orderIds.length) return []
  const { rows: released } = await db.query(
    'UPDATE orders SET stock_locked = FALSE WHERE id = ANY($1::uuid[]) AND stock_locked RETURNING id', [orderIds])
  if (!released.length) return []
  const ids = released.map((r) => r.id)
  const { rows: items } = await db.query(
    `SELECT item_type, ref_id, COALESCE(variant_key,'') AS variant_key, sum(qty)::int AS q
       FROM order_items WHERE order_id = ANY($1::uuid[]) GROUP BY 1,2,3`, [ids])
  for (const it of items) {
    if (it.item_type === 'product' && it.variant_key) {
      await db.query('UPDATE product_variants SET stock = stock + $3 WHERE product_id = $1 AND key = $2', [it.ref_id, it.variant_key, it.q])
      await syncProductStock(db, it.ref_id)
    } else if (it.item_type === 'product') {
      await db.query('UPDATE products SET stock = stock + $2, updated_at = now() WHERE id = $1', [it.ref_id, it.q])
    } else if (it.item_type === 'inventory') {
      await db.query('UPDATE inventory_items SET stock = stock + $2, updated_at = now() WHERE id = $1::uuid', [it.ref_id, it.q])
    } else if (it.item_type === 'addon') {
      await db.query('UPDATE add_ons SET stock = stock + $2 WHERE id = $1::int AND stock IS NOT NULL', [it.ref_id, it.q])
    }
  }
  return ids
}

// Kunci ulang stok untuk pesanan yang ditolak lalu bukti bayarnya diunggah ulang.
export async function relockOrder(db, orderId) {
  const { rows: items } = await db.query(
    `SELECT item_type, ref_id, COALESCE(variant_key,'') AS variant_key, max(name) AS name, sum(qty)::int AS q
       FROM order_items WHERE order_id = $1 GROUP BY 1,2,3 ORDER BY 1,2,3`, [orderId])
  for (const it of items) {
    let ok = 0
    if (it.item_type === 'product' && it.variant_key) {
      ok = (await db.query('UPDATE product_variants SET stock = stock - $3 WHERE product_id = $1 AND key = $2 AND stock >= $3', [it.ref_id, it.variant_key, it.q])).rowCount
      if (ok) await syncProductStock(db, it.ref_id)
    } else if (it.item_type === 'product') {
      ok = (await db.query('UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1 AND stock >= $2', [it.ref_id, it.q])).rowCount
    } else if (it.item_type === 'inventory') {
      ok = (await db.query('UPDATE inventory_items SET stock = stock - $2, updated_at = now() WHERE id = $1::uuid AND stock >= $2', [it.ref_id, it.q])).rowCount
    } else if (it.item_type === 'addon') {
      ok = (await db.query('UPDATE add_ons SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - $2 END WHERE id = $1::int AND (stock IS NULL OR stock >= $2)', [it.ref_id, it.q])).rowCount
    }
    if (!ok) throw outOfStock(it.name)
  }
  await db.query('UPDATE orders SET stock_locked = TRUE WHERE id = $1', [orderId])
}
