import { api, adminToken, assert, makeProduct, query, register, setup, tag, test } from './helpers.js'

setup()

async function withoutAiService(callback) {
  const url = process.env.AI_SERVICE_URL
  delete process.env.AI_SERVICE_URL
  try {
    return await callback()
  } finally {
    if (url !== undefined) process.env.AI_SERVICE_URL = url
  }
}

test('akun: validasi daftar, login salah, /me, ubah profil & kata sandi', async () => {
  const bad = await api('POST', '/auth/register', { body: { email: 'x', password: 'short' } })
  assert.equal(bad.status, 400)
  assert.ok(bad.data.errors.some((e) => e.field === 'email'))
  const email = `acc2-${tag}@test.local`
  const token = await register(email, null)
  const me = await api('GET', '/auth/me', { token })
  assert.equal(me.d.user.role, 'customer')
  assert.equal((await api('POST', '/auth/login', { body: { email, password: 'Wrong1234' } })).status, 401)

  const upd = await api('PATCH', '/auth/me', { token, body: { name: 'Salsa Aulia', phone: '081234567890' } })
  assert.equal(upd.d.user.name, 'Salsa Aulia')
  assert.equal((await api('PATCH', '/auth/me', { token, body: { phone: '123' } })).status, 400)
  assert.equal((await api('GET', '/me/dashboard', { token })).d.greetingName, 'Salsa Aulia')

  assert.equal((await api('POST', '/auth/change-password', { token, body: { currentPassword: 'Salah1234', password: 'BaruLagi123' } })).status, 400)
  assert.equal((await api('POST', '/auth/change-password', { token, body: { currentPassword: 'Passw0rd1', password: 'BaruLagi123' } })).status, 200)
  assert.equal((await api('POST', '/auth/login', { body: { email, password: 'BaruLagi123' } })).status, 200)
})

test('chatbot: intent dari dataset AI, eskalasi WhatsApp, status pesanan milik sendiri', async () => {
  const admin = await adminToken()
  const faqs = (await api('GET', '/faqs')).d
  assert.equal(faqs.items.length, 20)
  assert.ok(faqs.items.every((f) => /^int-\d{3}$/.test(f.id)))

  const ask = async (message, token) => (await api('POST', '/chat/message', { token, body: { message } })).d
  const cut = await ask('cut-off pesan jam berapa?')
  assert.equal(cut.faqId, 'int-010')
  assert.match(cut.reply, /14\.00 WIB/)
  assert.equal((await ask('bayarnya lewat apa kak?')).faqId, 'int-006')
  assert.equal((await ask('Apa itu Create Your Bouquet?')).faqId, 'int-012')
  assert.equal((await ask('ongkir ke bekasi berapa?')).faqId, 'int-018')
  assert.equal((await ask('siapa presiden indonesia')).faqId, 'int-016')

  // intent yang butuh admin menyertakan tautan WhatsApp; yang tidak butuh, tidak
  const esc = await ask('bisa ambil sendiri di toko?')
  assert.equal(esc.faqId, 'int-017')
  assert.match(esc.whatsappUrl, /^https:\/\/wa\.me\/62/)
  assert.equal(cut.whatsappUrl, undefined)

  // tidak dikenal → serahkan ke admin
  const unk = await withoutAiService(() => ask('zzz qqq www'))
  assert.equal(unk.source, 'handoff')
  assert.match(unk.whatsappUrl, /wa\.me/)
  assert.equal((await api('POST', '/chat/message', { body: { message: '' } })).status, 400)

  // tombol WhatsApp dimatikan di Pengaturan → tidak ada tautan
  await api('PUT', '/admin/settings', { token: admin, body: { whatsappEnabled: false } })
  assert.equal((await withoutAiService(() => ask('zzz qqq www'))).whatsappUrl, undefined)
  await api('PUT', '/admin/settings', { token: admin, body: { whatsappEnabled: true } })

  // cek status: tamu diminta login, pemilik melihat statusnya, orang lain tidak
  const P = await makeProduct(admin)
  const cust = await register(`chat-${tag}@test.local`, 'Chat')
  const other = await register(`chat2-${tag}@test.local`, 'Chat2')
  const { orderBody } = await import('./helpers.js')
  const o = (await api('POST', '/orders', { token: cust, body: orderBody({ items: [{ productId: P.id }] }) })).d
  assert.equal((await ask(`status ${o.orderNumber}`)).requiresLogin, true)
  assert.match((await ask(`cek ${o.orderNumber} dong`, cust)).reply, /Menunggu Pembayaran/)
  assert.match((await ask(`status ${o.orderNumber}`, other)).reply, /tidak ditemukan/)
  assert.ok((await query('SELECT count(*)::int n FROM chat_logs')).rows[0].n > 0, 'percakapan tersimpan')
})

test('chatbot: kontrak layanan AI, isolasi sesi, dan fallback timeout', async () => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalUrl = process.env.AI_SERVICE_URL
  const originalKey = process.env.AI_SERVICE_KEY
  const aiUrl = 'http://ai-contract-test.local'
  const calls = []
  let mockMode = 'success'
  let timeoutDelay

  process.env.AI_SERVICE_URL = aiUrl
  process.env.AI_SERVICE_KEY = 'test-key-must-not-be-sent'
  globalThis.fetch = async (input, init) => {
    if (String(input) === `${aiUrl}/chat`) {
      calls.push({ input: String(input), init, body: JSON.parse(init.body) })
      if (mockMode === 'timeout') {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('mock timeout')), { once: true })
        })
      }
      return Response.json({ jawaban: 'Jawaban dari AI mock' })
    }
    return originalFetch(input, init)
  }

  try {
    const firstCustomer = await register(`ai1-${tag}@test.local`, 'AI 1')
    const secondCustomer = await register(`ai2-${tag}@test.local`, 'AI 2')
    const ask = (token, message, sessionId) =>
      api('POST', '/chat/message', { token, body: { message, sessionId } })

    const first = await ask(firstCustomer, 'pertanyaan unik pertama', 'percakapan-sama')
    const second = await ask(secondCustomer, 'pertanyaan unik kedua', 'percakapan-sama')
    assert.equal(first.status, 200)
    assert.equal(first.d.reply, 'Jawaban dari AI mock')
    assert.equal(first.d.sessionId, 'percakapan-sama')
    assert.equal(second.d.sessionId, 'percakapan-sama')
    assert.deepEqual(Object.keys(calls[0].body).sort(), ['pesan', 'session_id'])
    assert.equal(calls[0].input, `${aiUrl}/chat`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers.authorization, undefined)

    mockMode = 'timeout'
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay === 8_000) {
        timeoutDelay = delay
        return originalSetTimeout(callback, 0, ...args)
      }
      return originalSetTimeout(callback, delay, ...args)
    }
    const timedOut = await ask(firstCustomer, 'z'.repeat(500), 'percakapan-lain')
    assert.equal(timedOut.status, 200)
    assert.equal(timedOut.d.source, 'handoff')
    assert.match(timedOut.d.reply, /belum paham maksudnya/)
    assert.equal(calls[2].body.pesan.length, 500)
    assert.equal(new Set(calls.map((call) => call.body.session_id)).size, 3)
    assert.equal(timeoutDelay, 8_000)
  } finally {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    if (originalUrl === undefined) delete process.env.AI_SERVICE_URL
    else process.env.AI_SERVICE_URL = originalUrl
    if (originalKey === undefined) delete process.env.AI_SERVICE_KEY
    else process.env.AI_SERVICE_KEY = originalKey
  }
})

test('chatbot: rekomendasi ke AI multi-turn, FAQ umum & fallback tetap jalan', async () => {
  const originalFetch = globalThis.fetch
  const originalUrl = process.env.AI_SERVICE_URL
  const aiUrl = 'http://ai-rec-test.local'
  const aiCalls = []

  process.env.AI_SERVICE_URL = aiUrl
  globalThis.fetch = async (input, init) => {
    if (String(input) === `${aiUrl}/chat`) {
      const body = JSON.parse(init.body)
      aiCalls.push(body)
      if (/rekomendasi/i.test(body.pesan)) {
        return Response.json({
          jawaban: 'Kakak mau gaya buket yang seperti apa? (romantis, manis, elegan). Kalau belum tahu, ketik saja "bebas".',
        })
      }
      if (/romantis/i.test(body.pesan)) {
        return Response.json({ jawaban: 'Untuk acara apa dan berapa budget Kakak?' })
      }
      return Response.json({ jawaban: 'Berikut rekomendasi buket romantis untuk wisuda di bawah Rp 300.000.' })
    }
    return originalFetch(input, init)
  }

  try {
    const cust = await register(`rec-${tag}@test.local`, 'Rec User')
    const ask = (message, sessionId) =>
      api('POST', '/chat/message', { token: cust, body: { message, sessionId } })

    // 1. Permintaan rekomendasi diteruskan ke AI (tidak dicegat FAQ int-013)
    const turn1 = await ask('Rekomendasi buket budget 300 ribu dong', 'sesi-rec-1')
    assert.equal(turn1.status, 200)
    assert.equal(turn1.d.source, 'ai')
    assert.match(turn1.d.reply, /gaya buket/)

    // 2. Jawaban lanjutan "romantis" & "harga 300 ribu untuk wisuda" tetap di sesi AI yang sama
    const turn2 = await ask('romantis', 'sesi-rec-1')
    assert.equal(turn2.d.source, 'ai')
    assert.match(turn2.d.reply, /budget/)

    const turn3 = await ask('harga 300 ribu untuk wisuda', 'sesi-rec-1')
    assert.equal(turn3.d.source, 'ai')
    assert.match(turn3.d.reply, /Rp 300\.000/)

    assert.equal(aiCalls.length, 3)
    assert.equal(new Set(aiCalls.map((c) => c.session_id)).size, 1)

    // 3. FAQ umum & quick reply tetap dijawab FAQ lokal tanpa memanggil AI
    const priceFaq = await ask('Buket wisuda harganya berapa?', 'sesi-rec-1')
    assert.equal(priceFaq.d.source, 'rule')
    assert.equal(priceFaq.d.faqId, 'int-003')

    const cutoffFaq = await ask('Jam cut-off', 'sesi-rec-1')
    assert.equal(cutoffFaq.d.source, 'rule')
    assert.equal(cutoffFaq.d.faqId, 'int-010')
    assert.equal(aiCalls.length, 3)

    // 4. Handoff WhatsApp tetap berfungsi
    const handoff = await ask('Hubungi admin', 'sesi-rec-1')
    assert.equal(handoff.d.source, 'handoff')
    assert.match(handoff.d.whatsappUrl, /^https:\/\/wa\.me\//)

    // 5. Jika AI_SERVICE_URL tidak diset, rekomendasi jatuh ke FAQ int-013
    const fallback = await withoutAiService(() => ask('Rekomendasi buket budget 300 ribu dong', 'sesi-rec-2'))
    assert.equal(fallback.d.source, 'rule')
    assert.equal(fallback.d.faqId, 'int-013')
  } finally {
    globalThis.fetch = originalFetch
    if (originalUrl === undefined) delete process.env.AI_SERVICE_URL
    else process.env.AI_SERVICE_URL = originalUrl
  }
})

test('rekomendasi: validasi, hanya produk aktif & tersedia sesuai budget, riwayat inferensi tersimpan', async () => {
  const admin = await adminToken()
  assert.equal((await api('POST', '/recommendations', { body: {} })).status, 400)
  assert.match((await api('POST', '/recommendations', { body: { budget: 350000 } })).data.errors[0].message, /tema atau acara/)
  assert.match((await api('POST', '/recommendations', { body: {} })).data.errors.find((e) => e.field === 'budget').message, /budget/i)
  const hidden = await makeProduct(admin, { price: 100000, occasion: ['graduation'], active: false })
  const visible = await makeProduct(admin, { price: 100000, occasion: ['graduation'], stock: 5 })
  const soldOut = await makeProduct(admin, { price: 100000, occasion: ['graduation'], stock: 0 })
  const rec = (await api('POST', '/recommendations', { body: { budget: 350000, theme: 'wisuda', occasion: 'graduation' } })).d
  assert.ok(rec.items.length > 0)
  assert.ok(rec.items.every((p) => p.price <= 350000 && p.stock > 0 && p.active))
  const ids = rec.items.map((p) => p.id)
  assert.ok(!ids.includes(hidden.id) && !ids.includes(soldOut.id))
  assert.equal(rec.source, 'rules')
  const logs = (await query("SELECT count(*)::int n FROM ai_inference_logs WHERE kind = 'recommendation'")).rows[0].n
  assert.ok(logs >= 1)
  const none = (await api('POST', '/recommendations', { body: { budget: 10000, theme: 'wisuda' } })).d
  assert.equal(none.items.length, 0)
  assert.match(none.message, /Belum ada buket/)
  void visible
})
