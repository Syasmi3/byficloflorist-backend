// Tes end-to-end terhadap database Postgres sungguhan.
// Jalankan: DATABASE_URL=... JWT_SECRET=... ADMIN_EMAIL=... ADMIN_PASSWORD=... npm test
// (pakai database KHUSUS tes, bukan database produksi; tes membuat dan mengubah data)
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import app from '../src/app.js'
import { pool, query } from '../src/db/pool.js'
import { expireOverdueOrders } from '../src/services/orders.js'

let base
let server
const log = []
const tag = Date.now().toString(36)

before_all()
function before_all() {
  test.before(async () => {
    server = createServer(app)
    await new Promise((r) => server.listen(0, r))
    base = `http://127.0.0.1:${server.address().port}/api/v1`
    // mode uji: buka cut-off sepanjang hari agar tes tidak bergantung jam
    await query('UPDATE store_settings SET cutoff_hour = 23, shipping_fee = 20000, bca_account_number = $1, bca_account_name = $2 WHERE id = 1', ['1234567890', 'TEST OWNER'])
  })
  test.after(async () => { server.close(); await pool.end() })
}

async function api(method, path, { token, body, form } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  let payload
  if (form) payload = form
  else if (body) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await fetch(`${base}${path}`, { method, headers, body: payload })
  const type = res.headers.get('content-type') ?? ''
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
  return { status: res.status, data, type }
}

async function register(email) {
  await query("DELETE FROM users WHERE email = $1", [email])
  const r = await api('POST', '/auth/register', { body: { email, password: 'Passw0rd1' } })
  assert.equal(r.status, 201)
  // ambil OTP: di mode uji kita set langsung terverifikasi lewat DB agar tidak bergantung email
  await query("UPDATE users SET verified = TRUE WHERE email = $1", [email])
  const l = await api('POST', '/auth/login', { body: { email, password: 'Passw0rd1' } })
  assert.equal(l.status, 200)
  return l.data.data.token
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)])
const proofForm = (buf = PNG, name = 'proof.png', type = 'image/png') => {
  const f = new FormData()
  f.append('proof', new Blob([buf], { type }), name)
  return f
}
const tomorrow = () => new Date(Date.now() + 36e5 * 24).toISOString().slice(0, 10)
const orderBody = (extra = {}) => ({
  items: [{ productId: 'catalog-1', qty: 1 }],
  recipientName: 'Sari', recipientPhone: '081234567890', address: 'Jl. Contoh No. 1, Depok',
  deliveryMethod: 'delivery', deliveryDate: tomorrow(), ...extra,
})

test('auth: validasi, login salah, /me', async () => {
  const bad = await api('POST', '/auth/register', { body: { email: 'x', password: 'short' } })
  assert.equal(bad.status, 400)
  assert.ok(bad.data.errors.some((e) => e.field === 'email'))
  const token = await register(`cust-${tag}@test.local`)
  const me = await api('GET', '/auth/me', { token })
  assert.equal(me.data.data.user.role, 'customer')
  const wrong = await api('POST', '/auth/login', { body: { email: `cust-${tag}@test.local`, password: 'Wrong1234' } })
  assert.equal(wrong.status, 401)
})

test('halaman admin ditolak untuk pelanggan dan tamu', async () => {
  const token = await register(`cust2-${tag}@test.local`)
  assert.equal((await api('GET', '/admin/overview')).status, 401)
  assert.equal((await api('GET', '/admin/overview', { token })).status, 403)
})

test('alur lengkap: pesan -> bukti -> verifikasi -> struk -> selesai', async () => {
  const cust = await register(`flow-${tag}@test.local`)
  const adminLogin = await api('POST', '/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })
  assert.equal(adminLogin.status, 200, 'akun admin dari npm run seed harus ada')
  const admin = adminLogin.data.data.token

  const before = (await api('GET', '/products/catalog-1')).data.data.stock

  // field wajib kosong ditolak
  const empty = await api('POST', '/orders', { token: cust, body: orderBody({ recipientName: '' }) })
  assert.equal(empty.status, 400)
  assert.ok(empty.data.errors.some((e) => e.field === 'recipientName'))

  const created = await api('POST', '/orders', { token: cust, body: orderBody() })
  assert.equal(created.status, 201)
  const o = created.data.data
  assert.match(o.orderNumber, /^BF-\d{12}$/)
  assert.equal(o.status, 'pending_payment')
  assert.equal(o.total, o.subtotal + o.shippingFee + o.uniqueCode)
  assert.equal(o.paymentInstructions.accountNumber, '1234567890')
  assert.equal((await api('GET', '/products/catalog-1')).data.data.stock, before - 1, 'stok terkunci saat pesanan dibuat')

  // struk belum bisa dibuka sebelum verifikasi
  assert.equal((await api('GET', `/orders/${o.id}/receipt`, { token: cust })).status, 409)

  // file tidak valid / terlalu besar ditolak
  const fake = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm(Buffer.from('MZ-not-an-image-at-all-just-text'), 'x.png') })
  assert.equal(fake.status, 400)
  const big = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)])) })
  assert.equal(big.status, 413)

  // pelanggan lain tidak bisa melihat pesanan / bukti bayar
  const other = await register(`other-${tag}@test.local`)
  assert.equal((await api('GET', `/orders/${o.id}`, { token: other })).status, 404)
  assert.equal((await api('POST', `/orders/${o.id}/payment-proof`, { token: other, form: proofForm() })).status, 404)

  const up = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm() })
  assert.equal(up.status, 200)
  assert.equal(up.data.data.status, 'awaiting_verification')

  assert.equal((await api('GET', `/orders/${o.id}/payment-proof`, { token: other })).status, 404)
  assert.equal((await api('GET', `/orders/${o.id}/payment-proof`)).status, 401)
  assert.equal((await api('GET', `/orders/${o.id}/payment-proof`, { token: admin })).status, 200)

  // admin menolak dengan alasan -> pelanggan unggah ulang
  assert.equal((await api('POST', `/admin/orders/${o.id}/reject`, { token: admin, body: {} })).status, 400)
  const rej = await api('POST', `/admin/orders/${o.id}/reject`, { token: admin, body: { reason: 'Amount does not match' } })
  assert.equal(rej.data.data.status, 'payment_rejected')
  assert.equal(rej.data.data.payment.rejectReason, 'Amount does not match')
  const re = await api('POST', `/orders/${o.id}/payment-proof`, { token: cust, form: proofForm() })
  assert.equal(re.data.data.status, 'awaiting_verification')

  const ver = await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })
  assert.equal(ver.data.data.status, 'processing')
  assert.equal((await api('POST', `/admin/orders/${o.id}/verify`, { token: admin })).status, 409, 'tidak bisa verifikasi dua kali')

  const pdf = await api('GET', `/orders/${o.id}/receipt`, { token: cust })
  assert.equal(pdf.status, 200)
  assert.equal(pdf.type, 'application/pdf')
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF')
  assert.equal((await api('GET', `/orders/${o.id}/receipt`, { token: other })).status, 404)
  assert.equal((await api('POST', `/orders/${o.id}/receipt/email`, { token: cust })).status, 200)

  // status berurutan
  assert.equal((await api('POST', `/admin/orders/${o.id}/status`, { token: admin, body: { status: 'completed' } })).status, 409)
  assert.equal((await api('POST', `/admin/orders/${o.id}/status`, { token: admin, body: { status: 'ready' } })).data.data.status, 'ready')
  assert.equal((await api('POST', `/admin/orders/${o.id}/status`, { token: admin, body: { status: 'completed' } })).data.data.status, 'completed')

  const detail = (await api('GET', `/orders/${o.id}`, { token: cust })).data.data
  assert.deepEqual(detail.timeline.map((t) => t.status),
    ['pending_payment', 'awaiting_verification', 'payment_rejected', 'awaiting_verification', 'processing', 'ready', 'completed'])

  // notifikasi lonceng muncul & bisa ditandai dibaca
  const n = (await api('GET', '/notifications', { token: cust })).data.data
  assert.ok(n.items.length >= 6 && n.unread >= 6)
  await api('POST', '/notifications/read-all', { token: cust })
  assert.equal((await api('GET', '/notifications', { token: cust })).data.data.unread, 0)

  // chatbot cek status: milik sendiri vs milik orang lain
  const mine = await api('POST', '/chat/message', { token: cust, body: { message: `status ${o.orderNumber}` } })
  assert.match(mine.data.data.reply, /Completed/)
  const theirs = await api('POST', '/chat/message', { token: other, body: { message: `status ${o.orderNumber}` } })
  assert.match(theirs.data.data.reply, /couldn't find/)
  const guest = await api('POST', '/chat/message', { body: { message: `status ${o.orderNumber}` } })
  assert.equal(guest.data.data.requiresLogin, true)

  // laporan penjualan cocok dengan data pesanan
  const rep = (await api('GET', '/admin/reports/sales', { token: admin })).data.data
  const db = (await query("SELECT count(*)::int n, COALESCE(sum(total),0)::int s FROM orders WHERE status IN ('processing','ready','completed')")).rows[0]
  assert.equal(rep.totals.orders, db.n)
  assert.equal(rep.totals.revenue, db.s)
})

test('stok habis tidak bisa dipesan & pesanan serentak tidak oversell', async () => {
  const cust = await register(`race-${tag}@test.local`)
  await query("UPDATE products SET stock = 1 WHERE id = 'catalog-2'")
  const results = await Promise.all([1, 2, 3].map(() => api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: 'catalog-2', qty: 1 }] }) })))
  const okCount = results.filter((r) => r.status === 201).length
  assert.equal(okCount, 1, 'hanya satu yang berhasil')
  assert.ok(results.filter((r) => r.status === 409).every((r) => r.data.code === 'OUT_OF_STOCK'))
  assert.equal((await query("SELECT stock FROM products WHERE id = 'catalog-2'")).rows[0].stock, 0)
  // batalkan -> stok kembali
  const created = results.find((r) => r.status === 201).data.data
  assert.equal((await api('POST', `/orders/${created.id}/cancel`, { token: cust })).data.data.status, 'cancelled')
  assert.equal((await query("SELECT stock FROM products WHERE id = 'catalog-2'")).rows[0].stock, 1)
  await query("UPDATE products SET stock = 10 WHERE id = 'catalog-2'")
})

test('cut-off 14.00 WIB: setelah cut-off tidak bisa dijadwalkan hari ini', async () => {
  const cust = await register(`cut-${tag}@test.local`)
  await query('UPDATE store_settings SET cutoff_hour = 0 WHERE id = 1') // selalu "setelah cut-off"
  const info = (await api('GET', '/orders/checkout-info')).data.data
  assert.equal(info.afterCutoff, true)
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10)
  const r = await api('POST', '/orders', { token: cust, body: orderBody({ deliveryDate: today }) })
  assert.equal(r.status, 400)
  assert.equal(r.data.code, 'INVALID_DELIVERY_DATE')
  const ok = await api('POST', '/orders', { token: cust, body: orderBody({ deliveryDate: info.minDate }) })
  assert.equal(ok.status, 201)
  await api('POST', `/orders/${ok.data.data.id}/cancel`, { token: cust })
  await query('UPDATE store_settings SET cutoff_hour = 23 WHERE id = 1')
})

test('pesanan melewati batas bayar -> expired & stok dilepas', async () => {
  const cust = await register(`exp-${tag}@test.local`)
  const before = (await query("SELECT stock FROM products WHERE id = 'catalog-3'")).rows[0].stock
  const c = await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: 'catalog-3', qty: 2 }] }) })
  assert.equal(c.status, 201)
  await query("UPDATE orders SET payment_deadline = now() - interval '1 minute' WHERE id = $1", [c.data.data.id])
  await expireOverdueOrders({ force: true })
  const d = (await api('GET', `/orders/${c.data.data.id}`, { token: cust })).data.data
  assert.equal(d.status, 'expired')
  assert.equal((await query("SELECT stock FROM products WHERE id = 'catalog-3'")).rows[0].stock, before)
  const up = await api('POST', `/orders/${d.id}/payment-proof`, { token: cust, form: proofForm() })
  assert.equal(up.status, 409)
  assert.equal(up.data.code, 'ORDER_EXPIRED')
})

test('game: desain dibatasi stok, simpan butuh login, checkout dari desain', async () => {
  const cust = await register(`game-${tag}@test.local`)
  const items = (await api('GET', '/game/items')).data.data.items
  assert.ok(items.length > 0 && items.every((i) => i.stock > 0))
  assert.equal((await api('POST', '/game/designs', { body: { name: 'x', items: [{ itemId: items[0].id, qty: 1 }] } })).status, 401)
  const tooMany = await api('POST', '/game/designs', { token: cust, body: { name: 'My Bouquet', items: [{ itemId: items[0].id, qty: items[0].stock + 1 }] } })
  assert.equal(tooMany.status, 409)
  const saved = await api('POST', '/game/designs', { token: cust, body: { name: 'My Bouquet', items: [{ itemId: items[0].id, qty: 2 }, { itemId: items[1].id, qty: 1 }] } })
  assert.equal(saved.status, 201)
  assert.equal(saved.data.data.total, items[0].price * 2 + items[1].price)
  const stockBefore = (await query('SELECT stock FROM inventory_items WHERE id = $1', [items[0].id])).rows[0].stock
  const ord = await api('POST', '/orders', { token: cust, body: orderBody({ items: [], designId: saved.data.data.id }) })
  assert.equal(ord.status, 201)
  assert.equal(ord.data.data.subtotal, saved.data.data.total)
  assert.equal((await query('SELECT stock FROM inventory_items WHERE id = $1', [items[0].id])).rows[0].stock, stockBefore - 2)
  await api('POST', `/orders/${ord.data.data.id}/cancel`, { token: cust })
  assert.equal((await query('SELECT stock FROM inventory_items WHERE id = $1', [items[0].id])).rows[0].stock, stockBefore)
})

test('admin CRUD produk & peringatan stok menipis', async () => {
  const admin = (await api('POST', '/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).data.data.token
  const c = await api('POST', '/admin/products', { token: admin, body: { name: `Tes ${tag}`, category: 'hand-bouquet', price: 123000, stock: 2, minStock: 3 } })
  assert.equal(c.status, 201)
  const id = c.data.data.id
  assert.equal((await api('POST', '/admin/products', { token: admin, body: { name: 'x' } })).status, 400)
  const ov = (await api('GET', '/admin/overview', { token: admin })).data.data
  assert.ok(ov.lowStock.products.some((p) => p.id === id))
  assert.equal((await api('PATCH', `/admin/products/${id}`, { token: admin, body: { stock: 0 } })).data.data.stock, 0)
  const pub = (await api('GET', '/products?availability=out-of-stock')).data.data
  assert.ok(pub.items.some((p) => p.id === id))
  // produk habis tidak bisa dipesan
  const cust = await register(`crud-${tag}@test.local`)
  assert.equal((await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: id, qty: 1 }] }) })).status, 409)
  assert.equal((await api('DELETE', `/admin/products/${id}`, { token: admin })).status, 200)
  assert.equal((await api('GET', `/products/${id}`)).status, 404)
})

test('pengaturan toko & validasi', async () => {
  const admin = (await api('POST', '/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).data.data.token
  assert.equal((await api('PUT', '/admin/settings', { token: admin, body: { cutoffHour: 30 } })).status, 400)
  const r = await api('PUT', '/admin/settings', { token: admin, body: { paymentDeadlineHours: 12 } })
  assert.equal(r.data.data.paymentDeadlineHours, 12)
  await api('PUT', '/admin/settings', { token: admin, body: { paymentDeadlineHours: 6 } })
})

test('chatbot FAQ, handoff WhatsApp, dan rekomendasi', async () => {
  const faq = (await api('POST', '/chat/message', { body: { message: 'what is the cut-off time?' } })).data.data
  assert.equal(faq.source, 'rule')
  assert.match(faq.reply, /\d\d:00 WIB/)
  const unknown = (await api('POST', '/chat/message', { body: { message: 'what is the meaning of life' } })).data.data
  assert.equal(unknown.source, 'handoff')
  assert.match(unknown.whatsappUrl, /^https:\/\/wa\.me\/62/)
  assert.equal((await api('POST', '/chat/message', { body: { message: '' } })).status, 400)

  assert.equal((await api('POST', '/recommendations', { body: {} })).status, 400)
  assert.equal((await api('POST', '/recommendations', { body: { budget: 350000 } })).status, 400)
  const rec = (await api('POST', '/recommendations', { body: { budget: 350000, theme: 'wisuda', occasion: 'graduation' } })).data.data
  assert.ok(rec.items.length > 0 && rec.items.every((p) => p.price <= 350000 && p.stock > 0))
  const logs = (await query("SELECT count(*)::int n FROM ai_inference_logs WHERE kind = 'recommendation'")).rows[0].n
  assert.ok(logs >= 1, 'riwayat inferensi tersimpan')
})
