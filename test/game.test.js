import { api, adminToken, assert, orderBody, proofForm, query, register, setup, tag, test } from './helpers.js'

setup()

const THUMB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function inventory(admin, name, extra = {}) {
  const r = await api('POST', '/admin/inventory', { token: admin, body: { name: `${name} ${tag}`, category: 'Bunga fresh', price: 10000, stock: 10, minStock: 2, ...extra } })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return r.d
}

test('game: item hanya yang aktif & stok ada; kategori & jasa rangkai tersedia', async () => {
  const admin = await adminToken()
  const a = await inventory(admin, 'Gerbera', { stock: 5 })
  const out = await inventory(admin, 'Habis', { stock: 0 })
  const off = await inventory(admin, 'Nonaktif', { active: false })
  const d = (await api('GET', '/game/items')).d
  const ids = d.items.map((i) => i.id)
  assert.ok(ids.includes(a.id))
  assert.ok(!ids.includes(out.id), 'item habis otomatis disembunyikan')
  assert.ok(!ids.includes(off.id), 'item nonaktif disembunyikan')
  assert.deepEqual(d.types.map((t) => t.gameType), ['main', 'fill', 'leaf', 'wrapping', 'paper', 'ribbon', 'acc'])
  assert.deepEqual(d.assemblyFee, { amount: 25000, enabled: true })
  const seeded = d.items.find((i) => i.assetKey === 'wrapping-hitam-tulle')
  assert.ok(seeded, 'item dari data tim DS ter-seed dengan kunci aset')
  assert.equal(seeded.price, 25000)
})

test('desain buket: simpan (login), layout & thumbnail, ringkasan, edit, batas stok, hapus', async () => {
  const admin = await adminToken()
  const flower = await inventory(admin, 'Mawar', { price: 15000, stock: 10 })
  const filler = await inventory(admin, 'Baby Breath', { category: 'Bunga pengisi', price: 10000, stock: 10 })
  const wrap = await inventory(admin, 'Wrap Hitam', { category: 'Pembungkus', price: 25000, stock: 3 })
  const ribbon = await inventory(admin, 'Pita Satin', { category: 'Pita', price: 5000, stock: 10 })
  const cust = await register(`dsn-${tag}@test.local`, 'Desainer')

  const items = [{ itemId: flower.id, qty: 5 }, { itemId: filler.id, qty: 2 }, { itemId: wrap.id, qty: 1 }, { itemId: ribbon.id, qty: 1 }]
  const layout = { wrap: wrap.id, card: 'Selamat wisuda!', nodes: [{ itemId: flower.id, x: 120.5, y: 80, rot: 12, scale: 1.2, flip: false, z: 3 }] }
  assert.equal((await api('POST', '/game/designs', { body: { name: 'x', items } })).status, 401)
  assert.equal((await api('POST', '/game/designs', { token: cust, body: { name: '', items } })).data.errors[0].message, 'Beri nama desainmu.')
  assert.equal((await api('POST', '/game/designs', { token: cust, body: { name: 'Kosong', items: [] } })).data.errors[0].message, 'Tambahkan minimal satu item ke buketmu.')
  assert.equal((await api('POST', '/game/designs', { token: cust, body: { name: 'Thumb', items, thumbnail: 'http://x/y.png' } })).status, 400)
  const over = await api('POST', '/game/designs', { token: cust, body: { name: 'Over', items: [{ itemId: wrap.id, qty: 4 }] } })
  assert.equal(over.status, 409)
  assert.match(over.data.message, /tersisa 3/)

  const saved = await api('POST', '/game/designs', { token: cust, body: { name: 'Buket Wisuda Salsa', items, layout, thumbnail: THUMB } })
  assert.equal(saved.status, 201, JSON.stringify(saved.data))
  const d = saved.d
  assert.equal(d.summary, '5 bunga · 2 filler · 1 wrap · 1 pita', 'ringkasan seperti di kartu Figma')
  assert.equal(d.price, 5 * 15000 + 2 * 10000 + 25000 + 5000)
  assert.equal(d.assemblyFee, 25000)
  assert.equal(d.total, d.price + 25000)
  assert.equal(d.allAvailable, true)
  assert.equal(d.statusLabel, 'Stok tersedia')
  assert.equal(d.thumbnail, THUMB)
  assert.deepEqual(d.layout, layout, 'layout tersimpan utuh agar desain bisa diedit lagi')

  // Edit (PUT): ganti jumlah & nama, thumbnail lama dipertahankan bila tidak dikirim
  const upd = (await api('PUT', `/game/designs/${d.id}`, { token: cust, body: { name: 'Buket Wisuda v2', items: [{ itemId: flower.id, qty: 3 }], layout: { card: 'v2' } } })).d
  assert.equal(upd.name, 'Buket Wisuda v2')
  assert.equal(upd.summary, '3 bunga')
  assert.equal(upd.thumbnail, THUMB)
  assert.equal(upd.layout.card, 'v2')

  // milik sendiri saja
  const other = await register(`dsn2-${tag}@test.local`, 'Lain')
  assert.equal((await api('GET', `/game/designs/${d.id}`, { token: other })).status, 404)
  assert.equal((await api('PUT', `/game/designs/${d.id}`, { token: other, body: { name: 'Curi', items } })).status, 404)
  assert.equal((await api('DELETE', `/game/designs/${d.id}`, { token: other })).status, 404)

  // stok item habis → "Stok belum tersedia"
  await api('PATCH', `/admin/inventory/${flower.id}`, { token: admin, body: { stock: 1 } })
  const list = (await api('GET', '/game/designs', { token: cust })).d
  assert.equal(list.items[0].allAvailable, false)
  assert.equal(list.items[0].statusLabel, 'Stok belum tersedia')
  assert.equal(list.items[0].items[0].available, false)

  assert.equal((await api('DELETE', `/game/designs/${d.id}`, { token: cust })).status, 200)
  assert.equal((await api('GET', '/game/designs', { token: cust })).d.items.length, 0)
})

test('checkout dari desain: jasa rangkai, stok item terkunci, kembali saat batal, dashboard menghitung desain', async () => {
  const admin = await adminToken()
  const flower = await inventory(admin, 'Tulip', { price: 20000, stock: 6 })
  const wrap = await inventory(admin, 'Wrap Krem', { category: 'Pembungkus', price: 20000, stock: 2 })
  const cust = await register(`dco-${tag}@test.local`, 'Checkout')
  const dsn = (await api('POST', '/game/designs', { token: cust, body: { name: 'Buket Tulip', items: [{ itemId: flower.id, qty: 4 }, { itemId: wrap.id, qty: 1 }] } })).d

  const prev = (await api('POST', '/orders/preview', { token: cust, body: orderBody({ designId: dsn.id }) })).d
  assert.equal(prev.summary.subtotal, 4 * 20000 + 20000)
  assert.equal(prev.summary.assemblyFee, 25000)
  assert.equal(prev.lines.length, 2)

  const o = await api('POST', '/orders', { token: cust, body: orderBody({ designId: dsn.id }) })
  assert.equal(o.status, 201, JSON.stringify(o.data))
  assert.equal(o.d.summary.assemblyFee, 25000)
  assert.equal(o.d.summary.total, 100000 + 25000 + 10000 + o.d.summary.uniqueCode)
  assert.equal(o.d.items.length, 2)
  const stock = async (id) => (await query('SELECT stock FROM inventory_items WHERE id = $1', [id])).rows[0].stock
  assert.equal(await stock(flower.id), 2)
  assert.equal(await stock(wrap.id), 1)

  // pesanan kedua melebihi stok item → ditolak dan tidak ada yang terkunci sebagian
  const dsn2 = (await api('POST', '/game/designs', { token: cust, body: { name: 'Buket 2', items: [{ itemId: flower.id, qty: 2 }, { itemId: wrap.id, qty: 1 }] } })).d
  await api('PATCH', `/admin/inventory/${wrap.id}`, { token: admin, body: { stock: 0 } })
  const fail = await api('POST', '/orders', { token: cust, body: orderBody({ designId: dsn2.id }) })
  assert.equal(fail.status, 409)
  assert.equal(fail.data.code, 'OUT_OF_STOCK')
  assert.equal(await stock(flower.id), 2, 'rollback: stok tulip tidak berkurang')
  await api('PATCH', `/admin/inventory/${wrap.id}`, { token: admin, body: { stock: 1 } })

  const dash = (await api('GET', '/me/dashboard', { token: cust })).d
  assert.equal(dash.designs.count, 2)
  assert.equal(dash.needPayment.count, 1)
  assert.ok(dash.needPayment.nearestDeadline)
  assert.equal(dash.runningOrders.count, 1)

  // jasa rangkai dimatikan admin → tidak dikenakan
  await api('PUT', '/admin/settings', { token: admin, body: { assemblyFeeEnabled: false } })
  const free = (await api('POST', '/orders/preview', { token: cust, body: orderBody({ designId: dsn.id }) })).d
  assert.equal(free.summary.assemblyFee, 0)
  await api('PUT', '/admin/settings', { token: admin, body: { assemblyFeeEnabled: true } })

  await api('POST', `/orders/${o.d.id}/cancel`, { token: cust })
  assert.equal(await stock(flower.id), 6)
  assert.equal(await stock(wrap.id), 2)
})
