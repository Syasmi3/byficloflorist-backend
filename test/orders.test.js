import { api, adminToken, assert, makeProduct, mails, orderBody, proofForm, query, register, setup, stockOf, tag, test, wibPlus } from './helpers.js'

setup()

test('alur lengkap sesuai Figma: checkout → bayar → tolak → unggah ulang → verifikasi → struk → kirim → selesai → ulasan', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin, { price: 100000, stock: 10, minStock: 2 })
  const email = `flow-${tag}@test.local`
  const cust = await register(email, 'Maya Sari')
  const other = await register(`other-${tag}@test.local`, 'Orang Lain')

  const info = (await api('GET', '/orders/checkout-info')).d
  const addOn = info.addOns[0]
  assert.equal(info.zones.length >= 5, true)

  // --- pratinjau "Ringkasan Pembayaran": kode unik dicadangkan lewat quoteToken
  const base = orderBody({ items: [{ productId: P.id, qty: 2, color: 'pink' }], addOns: [{ id: addOn.id }] })
  const prev = await api('POST', '/orders/preview', { token: cust, body: base })
  assert.equal(prev.status, 200, JSON.stringify(prev.data))
  const s = prev.d.summary
  assert.equal(s.subtotal, 200000)
  assert.equal(s.addOnsTotal, addOn.price)
  assert.equal(s.shipping.fee, 10000, 'Cimanggis = Zona 1')
  assert.equal(s.shipping.zoneName, 'Zona 1')
  assert.ok(s.uniqueCode >= 1 && s.uniqueCode <= 999)
  assert.equal(s.total, 200000 + addOn.price + 10000 + s.uniqueCode)
  assert.equal(await stockOf(P.id), 10, 'pratinjau tidak mengunci stok')

  // field wajib kosong → pesan per kolom (Indonesia)
  const empty = await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id }], recipientName: '' }) })
  assert.equal(empty.status, 400)
  assert.ok(empty.data.errors.some((e) => e.field === 'recipientName' && /wajib/.test(e.message)))

  // --- buat pesanan (pakai kode unik yang sama dengan pratinjau)
  const created = await api('POST', '/orders', { token: cust, body: { ...base, quoteToken: prev.d.quoteToken } })
  assert.equal(created.status, 201, JSON.stringify(created.data))
  const o = created.d
  assert.match(o.orderNumber, /^BF-\d{12}$/)
  assert.equal(o.status, 'pending_payment')
  assert.equal(o.summary.uniqueCode, s.uniqueCode)
  assert.equal(o.summary.total, s.total)
  assert.equal(o.paymentInstructions.accountNumber, '1234567890')
  assert.equal(o.progress.step, 1)
  assert.equal(o.delivery.slot, '13:00–15:00')
  assert.equal(o.cardMessage, 'Selamat ulang tahun!')
  assert.equal(o.items.find((i) => i.type === 'product').color, 'pink')
  assert.equal(await stockOf(P.id), 8, 'stok terkunci saat pesanan dibuat')

  // admin dapat notifikasi pesanan baru
  const an = (await api('GET', '/notifications', { token: admin })).d.items
  assert.ok(an.some((n) => n.title === 'Pesanan baru' && n.body.includes(o.orderNumber)))

  // struk belum bisa dibuka sebelum verifikasi
  assert.equal((await api('GET', `/orders/${o.id}/receipt`, { token: cust })).status, 409)

  // --- unggah bukti: nama pengirim & tanggal wajib; tanggal tidak boleh di masa depan
  const noName = new FormData()
  noName.append('proof', new Blob([Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)])], { type: 'image/png' }), 'x.png')
  const r1 = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: noName })
  assert.equal(r1.status, 400)
  assert.ok(r1.data.errors.some((e) => e.field === 'senderName'))
  const r2 = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm({ transferDate: wibPlus(3) }) })
  assert.equal(r2.status, 400)
  assert.ok(r2.data.errors.some((e) => e.field === 'transferDate'))
  assert.equal((await api('POST', `/orders/${o.id}/payment-proof`, { token: other, form: proofForm() })).status, 404)

  const up = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm({ senderName: 'Salsa Aulia' }) })
  assert.equal(up.status, 200, JSON.stringify(up.data))
  assert.equal(up.d.status, 'awaiting_verification')
  assert.ok((await api('GET', '/notifications', { token: admin })).d.items.some((n) => n.title === 'Bukti bayar baru masuk' && n.body.includes(o.orderNumber)))

  // bukti hanya untuk pemilik & admin
  assert.equal((await api('GET', `/orders/${o.id}/payment-proof`, { token: other })).status, 404)
  assert.equal((await api('GET', `/orders/${o.id}/payment-proof`)).status, 401)
  assert.equal((await api('GET', `/orders/${o.id}/payment-proof`, { token: admin })).status, 200)

  // detail admin (halaman Detail Pesanan)
  const ad = (await api('GET', `/admin/orders/${o.id}`, { token: admin })).d
  assert.equal(ad.payment.senderName, 'Salsa Aulia')
  assert.equal(ad.payment.file.name, 'bukti-transfer.png')
  assert.equal(ad.payment.file.mime, 'image/png')
  assert.ok(ad.payment.file.sizeBytes > 0)
  assert.equal(ad.customer.name, 'Maya Sari')
  assert.equal(ad.rejectReasons.length, 5)

  // --- tolak: alasan + catatan wajib; stok dikembalikan; pelanggan bisa unggah ulang
  assert.equal((await api('POST', `/admin/orders/${o.id}/reject`, { token: admin, body: { reasonCode: 'amount_mismatch' } })).status, 400)
  assert.equal((await api('POST', `/admin/orders/${o.id}/reject`, { token: admin, body: { reasonCode: 'ngawur', note: 'x yz' } })).status, 400)
  const rej = await api('POST', `/admin/orders/${o.id}/reject`, { token: admin, body: { reasonCode: 'amount_mismatch', note: 'Nominal yang masuk kurang Rp 87.' } })
  assert.equal(rej.d.status, 'rejected')
  assert.equal(rej.d.statusLabel, 'Ditolak')
  assert.equal(rej.d.payment.rejectReason, 'Nominal tidak sesuai')
  assert.equal(rej.d.payment.rejectNote, 'Nominal yang masuk kurang Rp 87.')
  assert.equal(await stockOf(P.id), 10, 'stok dikembalikan ke inventaris saat ditolak')
  assert.ok(mails.some((m) => m.to === email && /perlu diperiksa ulang/.test(m.subject)))
  const cn = (await api('GET', '/notifications', { token: cust })).d.items
  assert.ok(cn.some((n) => n.title === 'Pembayaran ditolak'))

  const re = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm() })
  assert.equal(re.d.status, 'awaiting_verification')
  assert.equal(await stockOf(P.id), 8, 'stok dikunci lagi saat bukti diunggah ulang')

  // --- verifikasi → struk
  const ver = await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })
  assert.equal(ver.d.status, 'processing')
  assert.equal(ver.d.progress.step, 3)
  assert.equal((await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })).status, 409, 'tidak bisa verifikasi dua kali')
  assert.ok(mails.some((m) => m.to === email && /sudah kami terima/.test(m.subject)))
  assert.ok(mails.some((m) => m.to === email && /sedang diproses/.test(m.subject)))
  const titles = (await api('GET', '/notifications', { token: cust })).d.items.map((n) => n.title)
  assert.ok(titles.includes('Struk digital sudah terbit') && titles.includes('Pesanan sedang disiapkan'))

  const pdf = await api('GET', `/orders/${o.id}/receipt`, { token: cust })
  assert.equal(pdf.status, 200)
  assert.equal(pdf.type, 'application/pdf')
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF')
  const rc = (await api('GET', `/orders/${o.id}/receipt/data`, { token: cust })).d
  assert.equal(rc.status, 'LUNAS')
  assert.equal(rc.receiptNumber, o.orderNumber)
  assert.equal(rc.paymentMethod, 'Transfer BCA')
  assert.equal(rc.summary.total, o.summary.total)
  assert.ok(rc.verifiedBy)
  assert.equal((await api('GET', `/orders/${o.id}/receipt`, { token: other })).status, 404)
  assert.equal((await api('POST', `/orders/${o.id}/receipt/email`, { token: admin })).status, 200)

  // --- kirim (dengan catatan kurir) → selesai
  assert.equal((await api('POST', `/admin/orders/${o.id}/complete`, { token: admin })).status, 409, 'harus dikirim dulu')
  const ship = await api('POST', `/admin/orders/${o.id}/ship`, { token: admin, body: { courierNote: 'Kurir toko, a.n. Budi' } })
  assert.equal(ship.d.status, 'shipped')
  assert.equal(ship.d.courierNote, 'Kurir toko, a.n. Budi')
  assert.ok(mails.some((m) => m.to === email && /sedang dikirim/.test(m.subject)))
  const done = await api('POST', `/admin/orders/${o.id}/complete`, { token: admin })
  assert.equal(done.d.status, 'completed')
  assert.equal(done.d.progress.step, 5)

  const detail = (await api('GET', `/orders/${o.id}`, { token: cust })).d
  assert.deepEqual(detail.timeline.map((t) => t.status),
    ['pending_payment', 'awaiting_verification', 'rejected', 'awaiting_verification', 'processing', 'shipped', 'completed'])
  assert.equal(detail.timeline[0].actor, 'Maya Sari (pelanggan)')
  assert.match(detail.timeline[4].actor, /\(admin\)/)

  // produk terjual & ulasan (hanya setelah selesai, satu per pesanan)
  assert.equal((await api('GET', `/products/${P.id}`)).d.sold, 2)
  const rv = await api('GET', `/products/${P.id}/reviews`, { token: cust })
  assert.equal(rv.d.canReview, true)
  assert.equal((await api('POST', `/products/${P.id}/reviews`, { token: other, body: { rating: 5 } })).status, 403)
  assert.equal((await api('POST', `/products/${P.id}/reviews`, { token: cust, body: { rating: 9 } })).status, 400)
  assert.equal((await api('POST', `/products/${P.id}/reviews`, { token: cust, body: { rating: 5, comment: 'Cantik banget!' } })).status, 201)
  assert.equal((await api('POST', `/products/${P.id}/reviews`, { token: cust, body: { rating: 4 } })).status, 403, 'satu ulasan per pesanan')
  const after = (await api('GET', `/products/${P.id}/reviews`, { token: cust })).d
  assert.equal(after.summary.count, 1)
  assert.equal(after.summary.average, 5)
  assert.equal(after.summary.distribution[5], 1)
  assert.equal(after.items[0].name, 'Maya Sari')
  assert.equal(after.canReview, false)
  assert.deepEqual((await api('GET', `/products/${P.id}`)).d.rating, { average: 5, count: 1 })

  // beranda pelanggan
  const dash = (await api('GET', '/me/dashboard', { token: cust })).d
  assert.equal(dash.greetingName, 'Maya Sari')
  assert.equal(dash.recentOrders[0].orderNumber, o.orderNumber)
  assert.equal(dash.runningOrders.count, 0)
})

test('aturan jadwal: cut-off, jam kirim, area di luar zona, ambil sendiri', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin)
  const cust = await register(`sched-${tag}@test.local`, 'Jadwal')
  const item = [{ productId: P.id, qty: 1 }]

  // jam kirim tidak dikenal / tanggal di masa lalu
  const bad = await api('POST', '/orders', { token: cust, body: orderBody({ items: item, deliverySlot: '09:00–10:00' }) })
  assert.equal(bad.status, 400)
  assert.ok(bad.data.errors.some((e) => e.field === 'deliverySlot'))
  const past = await api('POST', '/orders', { token: cust, body: orderBody({ items: item, deliveryDate: wibPlus(-1) }) })
  assert.equal(past.data.code, 'INVALID_DELIVERY_DATE')

  // setelah cut-off: hari ini ditolak, besok diterima ("dijadwalkan untuk hari berikutnya")
  await query('UPDATE store_settings SET cutoff_hour = 0 WHERE id = 1')
  const info = (await api('GET', '/orders/checkout-info')).d
  assert.equal(info.afterCutoff, true)
  assert.equal(info.minDate, wibPlus(1))
  const today = await api('POST', '/orders', { token: cust, body: orderBody({ items: item, deliveryDate: wibPlus(0) }) })
  assert.equal(today.data.code, 'INVALID_DELIVERY_DATE')
  assert.match(today.data.message, /hari berikutnya/)
  await query('UPDATE store_settings SET cutoff_hour = 23 WHERE id = 1')

  // area di luar zona → 422, tapi zoneId manual boleh
  const far = await api('POST', '/orders', { token: cust, body: orderBody({ items: item, districtCity: 'Surabaya' }) })
  assert.equal(far.status, 422)
  assert.equal(far.data.code, 'AREA_NOT_SERVED')
  const zones = (await api('GET', '/shipping/zones')).d.items
  const manual = await api('POST', '/orders', { token: cust, body: orderBody({ items: item, districtCity: 'Surabaya', zoneId: zones[4].id }) })
  assert.equal(manual.status, 201)
  assert.equal(manual.d.summary.shipping.fee, zones[4].fee)

  // ambil sendiri: tanpa alamat & tanpa ongkir
  const pick = await api('POST', '/orders', { token: cust, body: { items: item, deliveryMethod: 'pickup', recipientName: 'Sari', recipientPhone: '081234567890', deliveryDate: wibPlus(2) } })
  assert.equal(pick.status, 201, JSON.stringify(pick.data))
  assert.equal(pick.d.summary.shipping.fee, 0)
  assert.equal(pick.d.delivery.method, 'pickup')

  // jam kirim yang sudah lewat hari ini ditolak (hanya diuji bila belum lewat cut-off 23.00 WIB)
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hour12: false }))
  if (hour < 23 && hour >= 1) {
    const slot = await api('POST', '/orders', { token: cust, body: orderBody({ items: item, deliveryDate: wibPlus(0), deliverySlot: '00:00–23:59' }) })
    assert.equal(slot.data.code, 'SLOT_PASSED')
  }
})

test('stok: pesanan serentak tidak oversell, batal & kedaluwarsa mengembalikan stok, pengingat bayar', async () => {
  const admin = await adminToken()
  const P = await makeProduct(admin, { stock: 1, minStock: 1 })
  const cust = await register(`race-${tag}@test.local`, 'Race')
  const results = await Promise.all([1, 2, 3].map(() => api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id, qty: 1 }] }) })))
  assert.equal(results.filter((r) => r.status === 201).length, 1)
  assert.ok(results.filter((r) => r.status === 409).every((r) => r.data.code === 'OUT_OF_STOCK'))
  assert.equal(await stockOf(P.id), 0)
  const ok = results.find((r) => r.status === 201).d

  // admin dapat peringatan stok habis
  const an = (await api('GET', '/notifications', { token: admin })).d.items
  assert.ok(an.some((n) => n.title === 'Stok habis' && n.body.includes(P.name)))

  // pengingat bayar muncul sekali saat tinggal < 2 jam
  await query("UPDATE orders SET payment_deadline = now() + interval '90 minutes' WHERE id = $1", [ok.id])
  const { sweepOrders } = await import('../src/services/orders.js')
  await sweepOrders({ force: true })
  await sweepOrders({ force: true })
  const rem = (await api('GET', '/notifications', { token: cust })).d.items.filter((n) => n.title === 'Segera selesaikan pembayaran')
  assert.equal(rem.length, 1)
  assert.match(rem[0].body, /akan kedaluwarsa dalam/)

  // batal → stok kembali
  assert.equal((await api('POST', `/orders/${ok.id}/cancel`, { token: cust })).d.status, 'cancelled')
  assert.equal(await stockOf(P.id), 1)

  // kedaluwarsa → status expired + stok kembali + email + tidak bisa unggah bukti
  const o2 = (await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id, qty: 1 }] }) })).d
  assert.equal(await stockOf(P.id), 0)
  await query("UPDATE orders SET payment_deadline = now() - interval '1 minute' WHERE id = $1", [o2.id])
  await sweepOrders({ force: true })
  const d = (await api('GET', `/orders/${o2.id}`, { token: cust })).d
  assert.equal(d.status, 'expired')
  assert.equal(d.statusLabel, 'Kedaluwarsa')
  assert.equal(await stockOf(P.id), 1)
  assert.ok(mails.some((m) => /kedaluwarsa/.test(m.subject)))
  assert.match(d.timeline.at(-1).note, /Batas bayar 24 jam terlewati/)
  const up = await api('POST', `/orders/${d.id}/payment-proof`, { token: cust, form: proofForm() })
  assert.equal(up.data.code, 'ORDER_EXPIRED')

  // sapuan berulang tidak mengembalikan stok dua kali
  await sweepOrders({ force: true })
  assert.equal(await stockOf(P.id), 1)
})
