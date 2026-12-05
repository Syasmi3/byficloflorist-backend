// Bantuan bersama untuk tes end-to-end (database Postgres sungguhan; pakai database KHUSUS tes).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import app from '../src/app.js'
import { pool, query } from '../src/db/pool.js'

export { test, assert, query }
export const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`

let server
export let base
export const mails = [] // email yang "terkirim" (di dev dicetak ke konsol, kita tangkap di sini)

export function setup() {
  const orig = console.log
  test.before(async () => {
    console.log = (...a) => {
      const s = a.join(' ')
      const m = s.match(/\[DEV\] Email ke (\S+): (.*)/)
      if (m) mails.push({ to: m[1], subject: m[2] })
      else orig(...a)
    }
    server = createServer(app)
    await new Promise((r) => server.listen(0, r))
    base = `http://127.0.0.1:${server.address().port}/api/v1`
    // kondisi dasar: cut-off sepanjang hari, batas bayar 24 jam, rekening terisi, kode unik 1-999
    await query(`UPDATE store_settings SET cutoff_hour = 23, payment_deadline_hours = 24, bca_account_number = '1234567890', bca_account_name = 'TEST OWNER',
                   assembly_fee = 25000, assembly_fee_enabled = TRUE, unique_code_enabled = TRUE, unique_code_min = 1, unique_code_max = 999,
                   delivery_slots = '["00:00–23:59","10:00–12:00","13:00–15:00"]'::jsonb WHERE id = 1`)
  })
  test.after(async () => { console.log = orig; server.close(); await pool.end() })
}

export async function api(method, path, { token, body, form } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  let payload
  if (form) payload = form
  else if (body) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await fetch(`${base}${path}`, { method, headers, body: payload })
  const type = res.headers.get('content-type') ?? ''
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
  return { status: res.status, data, type, d: data?.data }
}

export async function register(email, name) {
  await query('DELETE FROM users WHERE email = $1', [email])
  const r = await api('POST', '/auth/register', { body: { email, password: 'Passw0rd1' } })
  assert.equal(r.status, 201)
  await query('UPDATE users SET verified = TRUE, name = $2 WHERE email = $1', [email, name ?? null])
  const l = await api('POST', '/auth/login', { body: { email, password: 'Passw0rd1' } })
  assert.equal(l.status, 200)
  return l.data.data.token
}

export async function adminToken() {
  const l = await api('POST', '/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })
  assert.equal(l.status, 200, 'akun admin dari npm run seed harus ada')
  return l.data.data.token
}

export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 1)])
export const wibToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })
export const wibPlus = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })

export const proofForm = (extra = {}, buf = PNG) => {
  const f = new FormData()
  f.append('proof', new Blob([buf], { type: 'image/png' }), 'bukti-transfer.png')
  f.append('senderName', extra.senderName ?? 'Pengirim Tes')
  f.append('transferDate', extra.transferDate ?? wibToday())
  return f
}

// Produk uji dengan harga & stok pasti (dibuat lewat API admin).
export async function makeProduct(admin, over = {}) {
  const id = `t-${Math.random().toString(36).slice(2, 8)}`
  const r = await api('POST', '/admin/products', { token: admin, body: { id, name: `Produk ${id}`, category: 'hand-bouquet', price: 100000, stock: 10, minStock: 2, color: ['pink', 'red'], ...over } })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return r.d
}

export const orderBody = (over = {}) => ({
  items: [], recipientName: 'Sari', recipientPhone: '081234567890', address: 'Jl. Contoh No. 1, RT 01/02',
  districtCity: 'Cimanggis, Depok', postalCode: '16451', deliveryMethod: 'delivery',
  deliveryDate: wibPlus(2), deliverySlot: '13:00–15:00', cardMessage: 'Selamat ulang tahun!', note: 'Kurangi baby breath', ...over,
})

export const stockOf = async (id) => (await query('SELECT stock FROM products WHERE id = $1', [id])).rows[0].stock
