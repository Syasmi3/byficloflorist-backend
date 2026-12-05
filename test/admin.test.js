import { PNG, api, adminToken, assert, makeProduct, mails, orderBody, proofForm, query, register, setup, tag, test, wibPlus } from './helpers.js'

setup()

// Selesaikan satu pesanan sampai "Selesai" (dipakai untuk menguji laporan).
async function completeOrder(admin, cust, items) {
  const o = (await api('POST', '/orders', { token: cust, body: orderBody({ items }) })).d
  await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm() })
  await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })
  await api('POST', `/admin/orders/${o.id}/ship`, { token: admin, body: {} })
  const done = await api('POST', `/admin/orders/${o.id}/complete`, { token: admin })
  assert.equal(done.d.status, 'completed')
  return done.d
}

test('akses admin: tamu 401, pelanggan 403, login admin khusus admin', async () => {
  const cust = await register(`acc-${tag}@test.local`, 'Acc')
  assert.equal((await api('GET', '/admin/overview')).status, 401)
  assert.equal((await api('GET', '/admin/overview', { token: cust })).status, 403)
  const wrong = await api('POST', '/auth/admin/login', { body: { email: `acc-${tag}@test.local`, password: 'Passw0rd1' } })
  assert.equal(wrong.status, 403)
  assert.equal(wrong.data.message, 'Akses ditolak. Halaman ini khusus admin.')
  const ok = await api('POST', '/auth/admin/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })
  assert.equal(ok.status, 200)
  assert.equal(ok.data.data.user.role, 'admin')
  assert.equal((await api('POST', '/auth/admin/login', { body: { email: process.env.ADMIN_EMAIL, password: 'SalahBanget1' } })).status, 401)
})

test('produk admin: validasi Indonesia, diskon, status stok, filter, galeri foto, hapus', async () => {
  const admin = await adminToken()
  const bad = await api('POST', '/admin/products', { token: admin, body: { name: '', category: 'bloom-box', price: 'abc', stock: -3 } })
  assert.equal(bad.status, 400)
  const msg = Object.fromEntries(bad.data.errors.map((e) => [e.field, e.message]))
  assert.equal(msg.name, 'Nama produk wajib diisi.')
  assert.equal(msg.price, 'Harga harus berupa angka.')
  assert.equal(msg.stock, 'Stok tidak boleh negatif.')

  const P = await makeProduct(admin, { price: 385000, originalPrice: 425000, description: 'Buket tangan peony.', stock: 12, minStock: 5 })
  assert.equal(P.discountPercent, 9)
  assert.equal(P.status, 'available')
  assert.equal(P.description, 'Buket tangan peony.')

  // status stok di tabel: tersedia / menipis / habis / disembunyikan
  const low = await makeProduct(admin, { stock: 4, minStock: 5 })
  const out = await makeProduct(admin, { stock: 0 })
  const hid = await makeProduct(admin, { active: false })
  const byStatus = async (s) => (await api('GET', `/admin/products?status=${s}&limit=50`, { token: admin })).d.items.map((p) => p.id)
  assert.ok((await byStatus('low')).includes(low.id))
  assert.ok((await byStatus('out')).includes(out.id))
  assert.ok((await byStatus('hidden')).includes(hid.id))
  assert.ok((await byStatus('available')).includes(P.id))
  const list = (await api('GET', `/admin/products?q=${P.name}&limit=5`, { token: admin })).d
  assert.equal(list.items[0].id, P.id)
  const st = list.stats
  assert.equal(st.total, st.available + st.low + st.out, 'kartu: total = tersedia + menipis + habis')
  assert.ok(st.low >= 1 && st.out >= 1)

  // ubah (PATCH) + pencarian id duplikat
  const upd = (await api('PATCH', `/admin/products/${P.id}`, { token: admin, body: { stock: 3, active: false } })).d
  assert.equal(upd.status, 'low')
  assert.equal(upd.active, false)
  assert.equal((await api('POST', '/admin/products', { token: admin, body: { id: P.id, name: 'Dobel', category: 'bloom-box', price: 1000 } })).status, 409)
  assert.equal((await api('PATCH', '/admin/products/tidak-ada', { token: admin, body: { stock: 1 } })).status, 404)

  // galeri foto: unggah (hanya gambar valid), foto pertama = utama, hapus
  const fake = new FormData(); fake.append('image', new Blob([Buffer.from('bukan gambar sama sekali, hanya teks')], { type: 'image/png' }), 'x.png')
  assert.equal((await api('POST', `/admin/products/${P.id}/images`, { token: admin, form: fake })).status, 400)
  const mk = () => { const f = new FormData(); f.append('image', new Blob([PNG], { type: 'image/png' }), 'foto.png'); return f }
  const g1 = (await api('POST', `/admin/products/${P.id}/images`, { token: admin, form: mk() })).d
  const g2 = (await api('POST', `/admin/products/${P.id}/images`, { token: admin, form: mk() })).d
  assert.equal(g2.images.length, 2)
  assert.equal(g2.image, g1.images[0], 'foto pertama jadi foto utama')
  const pub = await fetch(g2.images[1])
  assert.equal(pub.status, 200)
  assert.equal(pub.headers.get('content-type'), 'image/png')
  assert.equal(pub.headers.get('cross-origin-resource-policy'), 'cross-origin')
  const rm = (await api('DELETE', `/admin/products/${P.id}/images/0`, { token: admin })).d
  assert.equal(rm.images.length, 1)
  assert.equal(rm.image, g2.images[1])

  assert.equal((await api('DELETE', `/admin/products/${P.id}`, { token: admin })).status, 200)
  assert.equal((await api('GET', `/admin/products/${P.id}`, { token: admin })).status, 404)
})

test('peringatan stok menipis/habis muncul sekali saat melewati ambang', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin, { stock: 4, minStock: 3 })
  const cust = await register(`low-${tag}@test.local`, 'Low')
  const titles = async () => (await api('GET', '/notifications', { token: admin })).d.items.filter((n) => n.body.includes(P.name)).map((n) => n.title)
  await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id, qty: 1 }] }) }) // 3 = ambang → menipis
  assert.deepEqual(await titles(), ['Stok menipis'])
  await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id, qty: 1 }] }) }) // 2, masih menipis → tidak diulang
  assert.deepEqual(await titles(), ['Stok menipis'])
  await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id, qty: 2 }] }) }) // 0 → habis
  assert.deepEqual((await titles()).sort(), ['Stok habis', 'Stok menipis'])
})

test('inventaris: validasi, kartu, dikunci/terjual, +/-, hapus dikunci ditolak, gambar PNG', async () => {
  const admin = await adminToken()
  const bad = await api('POST', '/admin/inventory', { token: admin, body: { name: 'Mawar', category: 'Bunga ajaib', price: 'x', stock: -1 } })
  assert.equal(bad.status, 400)
  const m = Object.fromEntries(bad.data.errors.map((e) => [e.field, e.message]))
  assert.equal(m.category, 'Pilih kategori yang tersedia.')
  assert.equal(m.price, 'Harga satuan harus berupa angka.')
  assert.equal(m.stock, 'Stok tidak boleh negatif.')

  const it = (await api('POST', '/admin/inventory', { token: admin, body: { name: `Mawar Tes ${tag}`, category: 'Bunga fresh', price: 15000, stock: 20, minStock: 10 } })).d
  assert.equal(it.gameType, 'main')
  assert.equal(it.status, 'available')
  assert.equal(it.locked, 0)

  // +/- cepat, tidak boleh negatif
  assert.equal((await api('POST', `/admin/inventory/${it.id}/adjust`, { token: admin, body: { delta: -15 } })).d.stock, 5)
  assert.equal((await api('POST', `/admin/inventory/${it.id}/adjust`, { token: admin, body: { delta: -6 } })).status, 400)
  assert.equal((await api('POST', `/admin/inventory/${it.id}/adjust`, { token: admin, body: { delta: 10 } })).d.stock, 15)

  // dikunci oleh desain yang dipesan (Menunggu Pembayaran)
  const cust = await register(`inv-${tag}@test.local`, 'Inv')
  const design = (await api('POST', '/game/designs', { token: cust, body: { name: 'Buket Tes', items: [{ itemId: it.id, qty: 4 }] } })).d
  const o = (await api('POST', '/orders', { token: cust, body: orderBody({ designId: design.id }) })).d
  const row = (await api('GET', `/admin/inventory?q=Mawar Tes ${tag}`, { token: admin })).d.items[0]
  assert.equal(row.locked, 4)
  assert.equal(row.stock, 11)
  assert.equal(row.sold, 0)
  assert.equal((await api('DELETE', `/admin/inventory/${it.id}`, { token: admin })).data.code, 'ITEM_LOCKED')

  // selesai → terjual naik, dikunci turun
  await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm() })
  await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })
  await api('POST', `/admin/orders/${o.id}/ship`, { token: admin, body: {} })
  await api('POST', `/admin/orders/${o.id}/complete`, { token: admin })
  const row2 = (await api('GET', `/admin/inventory?q=Mawar Tes ${tag}`, { token: admin })).d.items[0]
  assert.equal(row2.locked, 0)
  assert.equal(row2.sold, 4)

  const list = (await api('GET', '/admin/inventory?limit=50', { token: admin })).d
  assert.equal(list.stats.total, list.stats.available + list.stats.low + list.stats.out)
  assert.ok(list.categories.includes('Pita'))

  // gambar: hanya PNG/WebP
  const jpeg = new FormData(); jpeg.append('image', new Blob([Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40)])], { type: 'image/jpeg' }), 'a.jpg')
  assert.equal((await api('POST', `/admin/inventory/${it.id}/image`, { token: admin, form: jpeg })).status, 400)
  const png = new FormData(); png.append('image', new Blob([PNG], { type: 'image/png' }), 'a.png')
  const withImg = (await api('POST', `/admin/inventory/${it.id}/image`, { token: admin, form: png })).d
  assert.equal((await fetch(withImg.image)).status, 200)

  // tidak dikunci lagi → boleh dihapus
  assert.equal((await api('DELETE', `/admin/inventory/${it.id}`, { token: admin })).status, 200)
})

test('pengaturan: rekening, operasional, kode unik, jasa rangkai, jam kirim', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin)
  const cust = await register(`set-${tag}@test.local`, 'Set')
  const item = [{ productId: P.id }]
  assert.equal((await api('PUT', '/admin/settings', { token: admin, body: { cutoffHour: 30 } })).status, 400)
  assert.equal((await api('PUT', '/admin/settings', { token: admin, body: { accountNumber: 'abc' } })).data.errors[0].message, 'Nomor rekening hanya boleh berisi angka.')
  assert.equal((await api('PUT', '/admin/settings', { token: admin, body: { uniqueCodeMin: 50, uniqueCodeMax: 10 } })).status, 400)
  assert.equal((await api('PUT', '/admin/settings', { token: admin, body: { deliverySlots: ['pagi'] } })).status, 400)

  // rentang kode unik Rp 1–99
  await api('PUT', '/admin/settings', { token: admin, body: { uniqueCodeMin: 1, uniqueCodeMax: 99 } })
  for (let i = 0; i < 5; i++) {
    const p = (await api('POST', '/orders/preview', { token: cust, body: orderBody({ items: item }) })).d
    assert.ok(p.summary.uniqueCode >= 1 && p.summary.uniqueCode <= 99)
  }
  // kode unik dimatikan → 0 dan tanpa quoteToken
  await api('PUT', '/admin/settings', { token: admin, body: { uniqueCodeEnabled: false } })
  const off = (await api('POST', '/orders/preview', { token: cust, body: orderBody({ items: item }) })).d
  assert.equal(off.summary.uniqueCode, 0)
  assert.equal(off.quoteToken, null)
  assert.equal(off.summary.total, 100000 + 10000)
  await api('PUT', '/admin/settings', { token: admin, body: { uniqueCodeEnabled: true, uniqueCodeMin: 1, uniqueCodeMax: 999 } })

  // jam kirim bisa diubah admin dan langsung berlaku di checkout
  await api('PUT', '/admin/settings', { token: admin, body: { deliverySlots: ['09:00–11:00', '14:00–16:00'] } })
  assert.deepEqual((await api('GET', '/orders/checkout-info')).d.deliverySlots, ['09:00–11:00', '14:00–16:00'])
  assert.equal((await api('POST', '/orders', { token: cust, body: orderBody({ items: item, deliverySlot: '13:00–15:00' }) })).status, 400)
  await api('PUT', '/admin/settings', { token: admin, body: { deliverySlots: ['00:00–23:59', '10:00–12:00', '13:00–15:00'] } })

  const s = (await api('PUT', '/admin/settings', { token: admin, body: { bankName: 'BCA', accountNumber: '1234 5678 90', accountName: 'by.ficlo florist', whatsappNumber: '628123456789', whatsappEnabled: true, paymentDeadlineHours: 24 } })).d
  assert.equal(s.accountNumber, '1234 5678 90')
  assert.equal(s.paymentDeadlineHours, 24)
  await api('PUT', '/admin/settings', { token: admin, body: { accountNumber: '1234567890' } })
})

test('zona ongkir: tambah, kata kunci, nonaktif, hapus', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin)
  const cust = await register(`zone-${tag}@test.local`, 'Zone')
  assert.equal((await api('POST', '/admin/shipping-zones', { token: admin, body: { name: 'Zona 9', area: '', fee: 1000 } })).status, 400)
  const z = (await api('POST', '/admin/shipping-zones', { token: admin, body: { name: 'Zona 9', area: 'Surabaya dan Malang', fee: 55000 } })).d
  // tanpa kata kunci eksplisit → diturunkan dari teks area
  const q = await api('POST', '/shipping/quote', { body: { districtCity: 'Gubeng, Surabaya' } })
  assert.equal(q.d.zone.id, z.id)
  assert.equal(q.d.fee, 55000)
  const o = (await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id }], districtCity: 'Surabaya' }) })).d
  assert.equal(o.summary.shipping.fee, 55000)

  // tarif diubah → pesanan lama tetap memakai tarif saat dibuat
  await api('PATCH', `/admin/shipping-zones/${z.id}`, { token: admin, body: { fee: 60000 } })
  assert.equal((await api('GET', `/orders/${o.id}`, { token: cust })).d.summary.shipping.fee, 55000)
  assert.equal((await api('POST', '/shipping/quote', { body: { districtCity: 'Surabaya' } })).d.fee, 60000)

  // nonaktif → tidak tampil/ tidak dipakai
  await api('PATCH', `/admin/shipping-zones/${z.id}`, { token: admin, body: { active: false } })
  assert.equal((await api('POST', '/shipping/quote', { body: { districtCity: 'Surabaya' } })).status, 422)
  assert.ok(!(await api('GET', '/shipping/zones')).d.items.some((x) => x.id === z.id))
  assert.equal((await api('DELETE', `/admin/shipping-zones/${z.id}`, { token: admin })).status, 200)
  assert.equal((await api('DELETE', `/admin/shipping-zones/${z.id}`, { token: admin })).status, 404)
  assert.equal((await api('GET', `/orders/${o.id}`, { token: cust })).status, 200, 'pesanan lama tetap utuh')
})

test('template email: 6 template, variabel dikenal, bisa diubah & dimatikan', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin)
  const email = `tpl-${tag}@test.local`
  const cust = await register(email, 'Tpl Customer')
  const list = (await api('GET', '/admin/email-templates', { token: admin })).d
  assert.deepEqual(list.items.map((t) => t.key), ['payment_received', 'processing', 'shipped', 'completed', 'payment_rejected', 'expired'])
  assert.deepEqual(list.items.map((t) => t.title), ['Pembayaran Diterima', 'Pesanan Diproses', 'Pesanan Dikirim', 'Pesanan Selesai', 'Pembayaran Ditolak', 'Pesanan Kedaluwarsa'])
  assert.deepEqual(list.variables, ['nama_pelanggan', 'nomor_pesanan', 'total', 'alasan', 'catatan_kurir'])

  const unknown = await api('PUT', '/admin/email-templates/shipped', { token: admin, body: { body: 'Halo {nama} pesananmu dikirim' } })
  assert.equal(unknown.status, 400)
  assert.match(unknown.data.message, /\{nama\}/)
  assert.equal((await api('PUT', '/admin/email-templates/ngawur', { token: admin, body: { enabled: false } })).status, 404)

  await api('PUT', '/admin/email-templates/shipped', { token: admin, body: { subject: 'Kiriman {nomor_pesanan} otw!', body: 'Hai {nama_pelanggan}, total {total}. {catatan_kurir}' } })
  await api('PUT', '/admin/email-templates/processing', { token: admin, body: { enabled: false } })

  const o = (await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id }] }) })).d
  await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm() })
  const before = mails.length
  await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })
  const sent = mails.slice(before).filter((m) => m.to === email).map((m) => m.subject)
  assert.equal(sent.length, 1, 'template "Pesanan Diproses" dimatikan → hanya email Pembayaran Diterima')
  assert.match(sent[0], /sudah kami terima/)
  await api('POST', `/admin/orders/${o.id}/ship`, { token: admin, body: { courierNote: 'Gojek' } })
  assert.ok(mails.some((m) => m.to === email && m.subject === `Kiriman ${o.orderNumber} otw!`))

  // kembalikan seperti semula
  await api('PUT', '/admin/email-templates/processing', { token: admin, body: { enabled: true } })
  await api('PUT', '/admin/email-templates/shipped', { token: admin, body: { subject: 'Pesanan {nomor_pesanan} sedang dikirim', body: 'Halo {nama_pelanggan}, pesananmu sudah dikirim. Mohon pastikan ada yang menerima di alamat tujuan. {catatan_kurir}' } })
})

test('daftar pesanan admin: tab status, pencarian, kartu; dashboard & laporan hanya menghitung pesanan Selesai', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin, { price: 200000, stock: 20 })
  const cust = await register(`rep-${tag}@test.local`, 'Rina Laporan')
  const before = (await api('GET', '/admin/reports/sales', { token: admin })).d
  const bo = (await api('GET', '/admin/overview', { token: admin })).d

  // satu selesai, satu menunggu verifikasi, satu menunggu bayar
  const done = await completeOrder(admin, cust, [{ productId: P.id, qty: 2 }])
  const wait = (await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id }] }) })).d
  await api('POST', `/orders/${wait.id}/payment-proof`, { token: cust, form: proofForm() })
  const pay = (await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id }] }) })).d

  const list = (await api('GET', '/admin/orders?limit=50', { token: admin })).d
  assert.equal(list.items[0].status, 'awaiting_verification', 'menunggu verifikasi diprioritaskan di atas')
  assert.ok(list.counts.all >= 3)
  assert.equal(list.counts.awaiting_verification, (await query("SELECT count(*)::int n FROM orders WHERE status='awaiting_verification'")).rows[0].n)
  assert.equal(list.cards.awaitingVerification, list.counts.awaiting_verification)
  assert.equal(list.cards.cutoffHour, 23)
  const tab = (await api('GET', '/admin/orders?status=pending_payment,awaiting_verification&limit=50', { token: admin })).d.items
  assert.ok(tab.length >= 2 && tab.every((o) => ['pending_payment', 'awaiting_verification'].includes(o.status)))
  const search = (await api('GET', `/admin/orders?q=${done.orderNumber}`, { token: admin })).d
  assert.equal(search.total, 1)
  assert.equal(search.items[0].customer.name, 'Rina Laporan')
  assert.equal((await api('GET', '/admin/orders?q=rina laporan&limit=50', { token: admin })).d.total >= 3, true)
  assert.equal((await api('GET', `/admin/orders?from=${wibPlus(-30)}&to=${wibPlus(-29)}`, { token: admin })).d.total, 0)

  // dashboard & laporan: hanya pesanan Selesai yang menjadi pendapatan
  const ov = (await api('GET', '/admin/overview', { token: admin })).d
  assert.equal(ov.cards.totalRevenue - bo.cards.totalRevenue, done.total)
  assert.equal(ov.cards.totalOrders - bo.cards.totalOrders, 3)
  assert.equal(ov.recentOrders.length, 4)
  assert.equal(ov.salesRecap.weekly.series.length, 7)
  assert.equal(ov.salesRecap.monthly.series.length, 4)
  assert.ok(ov.topProducts.length >= 1)
  const wk = ov.salesRecap.weekly.series.reduce((s, r) => s + r.revenue, 0)
  assert.ok(wk >= done.total)

  const rep = (await api('GET', '/admin/reports/sales', { token: admin })).d
  assert.equal(rep.cards.totalRevenue - before.cards.totalRevenue, done.total)
  assert.equal(rep.cards.completedOrders - before.cards.completedOrders, 1)
  assert.equal(rep.cards.averageOrder, Math.round(rep.cards.totalRevenue / rep.cards.completedOrders))
  assert.equal(rep.series.length, 7)
  const day = rep.series.find((r) => r.revenue > 0)
  assert.ok(day.topProduct)
  const monthly = (await api('GET', '/admin/reports/sales?granularity=monthly', { token: admin })).d
  assert.equal(monthly.series.length, 6)
  assert.ok(monthly.topProducts.length >= 1 && monthly.topProducts.length <= 5)
  const sold = monthly.topProducts.map((p) => p.sold)
  assert.deepEqual(sold, [...sold].sort((a, b) => b - a), 'terlaris diurutkan dari yang paling banyak terjual')
  assert.ok(sold[0] >= 2)

  // batal + kedaluwarsa masuk kartu "Ditolak / Kedaluwarsa"
  await query("UPDATE orders SET payment_deadline = now() - interval '1 minute' WHERE id = $1", [pay.id])
  const { sweepOrders } = await import('../src/services/orders.js')
  await sweepOrders({ force: true })
  const rep2 = (await api('GET', '/admin/reports/sales', { token: admin })).d
  assert.equal(rep2.cards.rejectedOrExpired - rep.cards.rejectedOrExpired, 1)
  assert.equal((await api('GET', '/admin/reports/sales?from=2026-12-31&to=2026-12-01', { token: admin })).status, 200)
})
