import { api, adminToken, assert, makeProduct, orderBody, query, register, setup, stockOf, tag, test, wibPlus } from './helpers.js'

setup()

const withVariants = (admin, over = {}) => makeProduct(admin, {
  price: 285000, stock: 0, category: 'bloom-box',
  variants: [
    { key: 's', label: 'Small', stems: 6, price: 285000, stock: 3 },
    { key: 'm', label: 'Medium', stems: 8, price: 385000, stock: 1 },
    { key: 'l', label: 'Large', stems: 15, price: 520000, stock: 2 },
  ], ...over,
})

test('katalog: filter kategori/harga/ukuran/ketersediaan, urutan, facet, tersembunyi', async () => {
  const admin = await adminToken()
  const V = await withVariants(admin)
  assert.equal(V.stock, 6, 'stok produk = total stok semua ukuran')
  assert.equal(V.priceFrom, 285000)
  assert.deepEqual(V.variants.map((v) => v.key), ['s', 'm', 'l'])

  const bySize = (await api('GET', '/products?size=l&limit=50')).d
  assert.ok(bySize.items.some((p) => p.id === V.id))
  assert.ok(bySize.items.every((p) => p.variants.some((v) => v.key === 'l')))

  const byPrice = (await api('GET', '/products?minPrice=500000&maxPrice=600000&limit=50')).d
  assert.ok(byPrice.items.some((p) => p.id === V.id), 'harga ukuran Large (520rb) masuk rentang')
  assert.ok(byPrice.items.every((p) => p.price >= 500000 || p.variants.some((v) => v.price >= 500000 && v.price <= 600000)))

  const multi = (await api('GET', '/products?category=bloom-box,vase-arrangement&limit=50')).d
  assert.ok(multi.items.length > 0 && multi.items.every((p) => ['bloom-box', 'vase-arrangement'].includes(p.category)))
  assert.ok(multi.facets.category['bloom-box'] >= 1)
  assert.equal((await api('GET', '/products?category=all&limit=2')).d.items.length, 2)

  const asc = (await api('GET', '/products?sort=price-asc&limit=50')).d.items.map((p) => p.price)
  assert.deepEqual(asc, [...asc].sort((a, b) => a - b))
  assert.equal((await api('GET', '/products?sort=newest&limit=1')).d.items[0].id, V.id, 'terbaru = produk yang baru dibuat')

  const out = await makeProduct(admin, { stock: 0 })
  const inStock = (await api('GET', '/products?availability=in-stock&limit=50')).d.items
  assert.ok(!inStock.some((p) => p.id === out.id))

  // disembunyikan admin → hilang dari katalog publik & tidak bisa dipesan
  const hidden = await makeProduct(admin, { active: false })
  assert.ok(!(await api('GET', '/products?limit=50&search=' + hidden.name)).d.items.some((p) => p.id === hidden.id))
  assert.equal((await api('GET', `/products/${hidden.id}`)).status, 404)
  const cust = await register(`cat-${tag}@test.local`, 'Cat')
  assert.equal((await api('POST', '/cart/items', { token: cust, body: { productId: hidden.id } })).status, 404)

  const cats = (await api('GET', '/products/categories')).d.items
  assert.ok(cats.find((c) => c.value === 'graduation-bouquet').label === 'Buket Wisuda')
})

test('keranjang: varian wajib, batas stok, item habis tidak dihitung, checkout dari keranjang', async () => {
  const admin = await adminToken()
  const V = await withVariants(admin)
  const P = await makeProduct(admin, { price: 150000, stock: 5 })
  const cust = await register(`cart-${tag}@test.local`, 'Cart')

  assert.equal((await api('GET', '/cart')).status, 401)
  const noVar = await api('POST', '/cart/items', { token: cust, body: { productId: V.id } })
  assert.equal(noVar.status, 400)
  assert.equal(noVar.data.code, 'VARIANT_REQUIRED')
  const tooMany = await api('POST', '/cart/items', { token: cust, body: { productId: V.id, variantKey: 'm', qty: 2 } })
  assert.equal(tooMany.status, 409)
  assert.match(tooMany.data.message, /Stok tersisa 1/)
  assert.equal((await api('POST', '/cart/items', { token: cust, body: { productId: P.id, color: 'hijau' } })).data.code, 'COLOR_NOT_AVAILABLE')

  assert.equal((await api('POST', '/cart/items', { token: cust, body: { productId: V.id, variantKey: 's', qty: 2 } })).status, 201)
  assert.equal((await api('POST', '/cart/items', { token: cust, body: { productId: P.id, color: 'pink', qty: 1 } })).status, 201)
  const again = await api('POST', '/cart/items', { token: cust, body: { productId: P.id, color: 'pink', qty: 1 } })
  const cart = again.d
  assert.equal(cart.items.length, 2, 'baris identik digabung')
  assert.equal(cart.items.find((i) => i.productId === P.id).qty, 2)
  assert.equal(cart.summary.subtotal, 2 * 285000 + 2 * 150000)
  assert.equal(cart.items.find((i) => i.productId === V.id).variantLabel, 'Small')

  const line = cart.items.find((i) => i.productId === P.id)
  assert.equal((await api('PATCH', `/cart/items/${line.id}`, { token: cust, body: { qty: 6 } })).status, 409)
  assert.equal((await api('PATCH', `/cart/items/${line.id}`, { token: cust, body: { qty: 3 } })).d.items.find((i) => i.id === line.id).qty, 3)

  // stok ukuran Small habis → "Stok belum tersedia" dan tidak masuk subtotal
  await api('PATCH', `/admin/products/${V.id}`, { token: admin, body: { variants: [{ key: 's', label: 'Small', stems: 6, price: 285000, stock: 0 }, { key: 'm', label: 'Medium', price: 385000, stock: 1 }] } })
  const c2 = (await api('GET', '/cart', { token: cust })).d
  const small = c2.items.find((i) => i.productId === V.id)
  assert.equal(small.available, false)
  assert.equal(small.statusLabel, 'Stok belum tersedia')
  assert.equal(c2.summary.subtotal, 3 * 150000)
  assert.equal(c2.summary.unavailableCount, 1)

  // checkout dari keranjang: item tak tersedia dilewati, keranjang yang terpakai dikosongkan
  const order = await api('POST', '/orders', { token: cust, body: orderBody({ fromCart: true }) })
  assert.equal(order.status, 201, JSON.stringify(order.data))
  assert.equal(order.d.items.length, 1)
  assert.equal(order.d.summary.subtotal, 450000)
  assert.equal(order.d.items[0].color, 'pink')
  assert.equal(await stockOf(P.id), 2)
  const c3 = (await api('GET', '/cart', { token: cust })).d
  assert.equal(c3.items.length, 1, 'hanya item yang tidak tersedia tersisa')
  assert.equal((await api('DELETE', `/cart/items/${c3.items[0].id}`, { token: cust })).d.items.length, 0)
  await api('POST', `/orders/${order.d.id}/cancel`, { token: cust })
  assert.equal(await stockOf(P.id), 5)
})

test('varian ukuran: harga & stok per ukuran terkunci dan kembali saat batal', async () => {
  const admin = await adminToken()
  const V = await withVariants(admin)
  const cust = await register(`var-${tag}@test.local`, 'Var')

  const noSize = await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: V.id, qty: 1 }] }) })
  assert.equal(noSize.status, 400)
  const o = await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: V.id, variantKey: 'l', qty: 2 }] }) })
  assert.equal(o.status, 201, JSON.stringify(o.data))
  assert.equal(o.d.summary.subtotal, 2 * 520000)
  assert.equal(o.d.items[0].variantLabel, 'Large')
  const after = (await api('GET', `/products/${V.id}`)).d
  assert.equal(after.variants.find((v) => v.key === 'l').stock, 0)
  assert.equal(after.stock, 4, 'stok total ikut turun')

  const more = await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: V.id, variantKey: 'l', qty: 1 }] }) })
  assert.equal(more.status, 409)
  assert.match(more.data.message, /Large/)

  await api('POST', `/orders/${o.d.id}/cancel`, { token: cust })
  const back = (await api('GET', `/products/${V.id}`)).d
  assert.equal(back.variants.find((v) => v.key === 'l').stock, 2)
  assert.equal(back.stock, 6)
})

test('alamat tersimpan: default otomatis, ganti default, hapus, dipakai saat checkout', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin)
  const cust = await register(`addr-${tag}@test.local`, 'Addr')
  const bad = await api('POST', '/addresses', { token: cust, body: { recipientName: 'N', phone: '123', street: 'x', districtCity: '' } })
  assert.equal(bad.status, 400)
  assert.ok(bad.data.errors.some((e) => e.field === 'phone'))

  const a1 = (await api('POST', '/addresses', { token: cust, body: { label: 'Rumah', recipientName: 'Nadya Putri', phone: '0812-3456-7890'.replace(/-/g, ''), street: 'Jl. Tebet Barat Dalam II No. 8', districtCity: 'Tebet, Jakarta Selatan', postalCode: '12810', landmark: 'pagar hitam' } })).d
  assert.equal(a1.isDefault, true)
  const a2 = (await api('POST', '/addresses', { token: cust, body: { label: 'Kantor', recipientName: 'Salsa', phone: '081298765432', street: 'Jl. Margonda Raya 100', districtCity: 'Beji, Depok', isDefault: true } })).d
  assert.equal(a2.isDefault, true)
  let list = (await api('GET', '/addresses', { token: cust })).d.items
  assert.deepEqual(list.map((a) => [a.label, a.isDefault]), [['Kantor', true], ['Rumah', false]])
  assert.match(list[1].fullAddress, /Tebet/)

  const o = await api('POST', '/orders', { token: cust, body: { items: [{ productId: P.id }], addressId: a1.id, deliveryDate: wibPlus(2), deliverySlot: '13:00–15:00', cardMessage: 'Halo' } })
  assert.equal(o.status, 201, JSON.stringify(o.data))
  assert.equal(o.d.recipient.name, 'Nadya Putri')
  assert.equal(o.d.recipient.landmark, 'pagar hitam')
  assert.equal(o.d.summary.shipping.zoneName, 'Zona 3', 'Tebet, Jakarta Selatan = Zona 3')

  // alamat orang lain tidak bisa dipakai
  const other = await register(`addr2-${tag}@test.local`, 'Lain')
  const steal = await api('POST', '/orders', { token: other, body: { items: [{ productId: P.id }], addressId: a1.id, deliveryDate: wibPlus(2), deliverySlot: '13:00–15:00' } })
  assert.equal(steal.status, 404)

  // simpan alamat dari form checkout
  await api('POST', '/orders', { token: other, body: orderBody({ items: [{ productId: P.id }], saveAddress: true, addressLabel: 'Rumah Baru' }) })
  const saved = (await api('GET', '/addresses', { token: other })).d.items
  assert.equal(saved.length, 1)
  assert.equal(saved[0].label, 'Rumah Baru')
  assert.equal(saved[0].isDefault, true)

  // hapus alamat default → alamat lain jadi default
  await api('DELETE', `/addresses/${a2.id}`, { token: cust })
  list = (await api('GET', '/addresses', { token: cust })).d.items
  assert.equal(list.length, 1)
  assert.equal(list[0].isDefault, true)
  assert.equal((await api('PATCH', `/addresses/${list[0].id}`, { token: other, body: { label: 'x' } })).status, 404)
})

test('wishlist: tambah, lihat, hapus, tanda di detail produk', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin)
  const cust = await register(`wish-${tag}@test.local`, 'Wish')
  assert.equal((await api('POST', `/wishlist/${P.id}`)).status, 401)
  assert.equal((await api('POST', `/wishlist/${P.id}`, { token: cust })).status, 201)
  assert.equal((await api('POST', `/wishlist/${P.id}`, { token: cust })).status, 201, 'idempoten')
  assert.equal((await api('POST', '/wishlist/tidak-ada', { token: cust })).status, 404)
  assert.deepEqual((await api('GET', '/wishlist', { token: cust })).d.items.map((p) => p.id), [P.id])
  assert.equal((await api('GET', `/products/${P.id}`, { token: cust })).d.wishlisted, true)
  assert.equal((await api('GET', `/products/${P.id}`)).d.wishlisted, false)
  await api('DELETE', `/wishlist/${P.id}`, { token: cust })
  assert.equal((await api('GET', '/wishlist', { token: cust })).d.items.length, 0)
})
