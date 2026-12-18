import { createHash } from 'node:crypto'
import { query } from '../db/pool.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings } from '../services/settings.js'
import { aiConfigured, callService, logInference } from '../services/ai.js'
import { sweepOrders } from '../services/orders.js'
import { STATUS_LABEL } from '../services/notify.js'

const QUICK_REPLIES = ['Cara pesan', 'Jam cut-off', 'Area pengiriman', 'Cek status pesanan', 'Hubungi admin']
const QUICK_REPLY_SET = new Set(QUICK_REPLIES.map((q) => q.toLowerCase()))
const ORDER_NO = /\bBF-?(\d{8})(\d{4})\b/i
const AI_TIMEOUT_MS = 8_000
const RECOMMENDATION_WORDS =
  /\b(rekomendasi\w*|rekomen\w*|recommend\w*|saran\w*|suggest\w*|pilihin|pilihkan|pilihkin|bingung|enaknya|cocoknya|bagusnya|budget|bajet)\b/
const RECOMMENDATION_TOPIC =
  /\b(cocok|kado|hadiah|ulang tahun|ultah|anniversary|hari jadi|valentine|pacar|pasangan|ibu|mama|sahabat|teman)\b/
const NON_RECOMMENDATION_QUERY =
  /\b(harga\w*|pricelist|ongkir|ongkos|biaya kirim|diskon|promo|voucher|nego|berapa hari|berapa lama|lama pengerjaan|waktu pengerjaan|cut-off|cutoff|buka|tutup|jam operasional|ready|stok|stock|status pesanan|lacak|tracking|batal\w*|cancel|refund|komplain|rusak|layu|pickup|ambil sendiri|ambil di|create your bouquet|game|h-\d+|keburu|borongan|pesan banyak)\b/

const normalize = (s) => ` ${s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ')} `
const STOP = new Set(['yang', 'dan', 'atau', 'ini', 'itu', 'kak', 'dong', 'sih', 'aja', 'ada', 'apa', 'bisa', 'ga', 'gak', 'nggak', 'ya', 'di', 'ke', 'untuk', 'saya', 'aku', 'min'])
const tokens = (s) => normalize(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w))
const scopedSessionId = (sessionId, userId) =>
  createHash('sha256').update(`${userId ?? 'guest'}:${sessionId}`).digest('hex')

function isRecommendationRequest(text) {
  const norm = normalize(text)
  if (RECOMMENDATION_WORDS.test(norm)) return true
  if (RECOMMENDATION_TOPIC.test(norm) && !NON_RECOMMENDATION_QUERY.test(norm)) return true
  return false
}

function isAiAwaitingFollowUp(message = '') {
  return /(\?|ketik saja|silakan (sebutkan|pilih|ketik|masukkan|isi)|mau (gaya|warna|acara|momen|budget)|berapa budget)/i.test(
    message
  )
}

async function getLastBotTurn(sessionKey) {
  try {
    const { rows } = await query(
      `SELECT source, message FROM chat_logs WHERE session_id = $1 AND role = 'bot' ORDER BY id DESC LIMIT 1`,
      [sessionKey]
    )
    return rows[0] ?? null
  } catch {
    return null
  }
}

async function callAiChat({ text, sessionKey, userId, settings }) {
  const started = Date.now()
  const pesan = text.slice(0, 500)
  try {
    const out = await callService(
      process.env.AI_SERVICE_URL,
      null,
      '/chat',
      { pesan, session_id: sessionKey },
      AI_TIMEOUT_MS
    )
    const jawaban = typeof out?.jawaban === 'string' ? out.jawaban.trim() : ''
    if (!jawaban) throw new Error('Jawaban kosong dari layanan AI')
    await logInference({
      userId,
      kind: 'chat',
      input: { pesan },
      output: out,
      source: 'ai-service',
      latencyMs: Date.now() - started,
    })
    return { reply: jawaban, source: 'ai' }
  } catch (err) {
    await logInference({
      userId,
      kind: 'chat',
      input: { pesan },
      source: 'ai-service',
      latencyMs: Date.now() - started,
      error: err.message,
    })
    return ruleFallback(settings, true)
  }
}

// Tautan WhatsApp admin; null bila fitur dimatikan di Pengaturan toko.
const waUrl = (s, text = 'Halo by.Ficlo, saya butuh bantuan.') =>
  s.whatsapp_enabled ? `https://wa.me/${s.whatsapp_number}?text=${encodeURIComponent(text)}` : null
const ruleFallback = (settings, degraded = false) => ({
  reply: 'Maaf, aku belum paham maksudnya. Admin kami siap membantu lewat WhatsApp.',
  source: 'handoff',
  ...(degraded && { degraded: true }),
  ...(waUrl(settings) && { whatsappUrl: waUrl(settings) }),
})

async function statusReply(user, raw, settings) {
  if (!user) return { reply: 'Silakan masuk (login) dulu supaya aku bisa mengecek status pesananmu.', source: 'rule', requiresLogin: true }
  await sweepOrders()
  const number = `BF-${raw[1]}${raw[2]}`
  const { rows } = await query('SELECT * FROM orders WHERE order_number = $1 AND user_id = $2', [number, user.id])
  if (!rows[0]) {
    return { reply: `Pesanan ${number} tidak ditemukan di akunmu. Periksa lagi nomornya, atau hubungi admin.`, source: 'rule', whatsappUrl: waUrl(settings) }
  }
  const o = rows[0]
  return {
    reply: `Pesanan ${o.order_number}: ${STATUS_LABEL[o.status]}. Total Rp ${o.total.toLocaleString('id-ID')}, dijadwalkan ${o.delivery_date}${o.delivery_slot ? ` (${o.delivery_slot})` : ''}.`,
    source: 'rule', orderId: o.id,
  }
}

// Cocokkan pesan dengan intent: kata kunci (bobot 3) + kemiripan dengan variasi pertanyaan.
async function matchFaq(text) {
  const { rows } = await query('SELECT * FROM faqs WHERE active ORDER BY sort_order')
  const norm = normalize(text)
  const words = new Set(tokens(text))
  let best = null
  for (const f of rows) {
    let score = 0
    for (const k of f.keywords) if (norm.includes(` ${k.toLowerCase()} `)) score += 3
    let bestVar = 0
    for (const v of [f.question, ...f.variations]) {
      if (normalize(v).trim() === norm.trim()) { bestVar = 10; break }
      const vt = tokens(v)
      if (vt.length) bestVar = Math.max(bestVar, (vt.filter((w) => words.has(w)).length / vt.length) * 4)
    }
    score += bestVar
    if (!best || score > best.score) best = { faq: f, score }
  }
  return best && best.score >= 3 ? best.faq : null
}

export const faqs = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT id, category, question, answer, escalate FROM faqs WHERE active ORDER BY sort_order')
  res.json({ status: 'success', data: { items: rows, quickReplies: QUICK_REPLIES } })
})

async function logTurn(sessionId, userId, userText, reply) {
  try {
    await query(
      `INSERT INTO chat_logs (session_id, user_id, role, message, source) VALUES ($1,$2,'user',$3,NULL), ($1,$2,'bot',$4,$5)`,
      [sessionId, userId ?? null, userText, reply.reply, reply.source])
  } catch (err) {
    console.error('[chat] gagal mencatat log:', err.message)
  }
}

export const message = asyncHandler(async (req, res) => {
  const { message: text, sessionId } = req.body
  const sessionKey = scopedSessionId(sessionId, req.user?.id)
  const settings = await getSettings()
  const norm = normalize(text)
  let reply

  const orderNo = text.match(ORDER_NO)
  if (orderNo) {
    reply = await statusReply(req.user, orderNo, settings)
  } else if (/\b(hubungi admin|chat admin|bicara admin|talk to admin|manusia|operator)\b/.test(norm)) {
    reply = { reply: 'Siap! Kamu bisa langsung chat admin kami lewat WhatsApp.', source: 'handoff', whatsappUrl: waUrl(settings) }
  } else {
    const isQuickReply = QUICK_REPLY_SET.has(text.trim().toLowerCase())
    const aiEnabled = aiConfigured()
    const lastBotTurn = aiEnabled && !isQuickReply ? await getLastBotTurn(sessionKey) : null
    const continuingAiSession = Boolean(
      lastBotTurn && lastBotTurn.source === 'ai' && isAiAwaitingFollowUp(lastBotTurn.message)
    )

    if (aiEnabled && !isQuickReply && (isRecommendationRequest(text) || continuingAiSession)) {
      reply = await callAiChat({ text, sessionKey, userId: req.user?.id, settings })
    } else {
      const faq = await matchFaq(text)
      if (faq && !(aiEnabled && faq.id === 'int-013')) {
        reply = {
          reply: faq.answer,
          source: 'rule',
          faqId: faq.id,
          ...(faq.escalate && waUrl(settings) && { whatsappUrl: waUrl(settings) }),
        }
      } else if (aiEnabled) {
        reply = await callAiChat({ text, sessionKey, userId: req.user?.id, settings })
      } else if (faq) {
        reply = {
          reply: faq.answer,
          source: 'rule',
          faqId: faq.id,
          ...(faq.escalate && waUrl(settings) && { whatsappUrl: waUrl(settings) }),
        }
      } else {
        reply = ruleFallback(settings)
      }
    }
  }

  await logTurn(sessionKey, req.user?.id, text, reply)
  res.json({ status: 'success', data: { sessionId, ...reply, quickReplies: QUICK_REPLIES } })
})
