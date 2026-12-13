import { createHash } from 'node:crypto'
import { query } from '../db/pool.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings } from '../services/settings.js'
import { aiConfigured, callService, logInference } from '../services/ai.js'
import { sweepOrders } from '../services/orders.js'
import { STATUS_LABEL } from '../services/notify.js'

const QUICK_REPLIES = ['Cara pesan', 'Jam cut-off', 'Area pengiriman', 'Cek status pesanan', 'Hubungi admin']
const ORDER_NO = /\bBF-?(\d{8})(\d{4})\b/i
const AI_TIMEOUT_MS = 8_000

const normalize = (s) => ` ${s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ')} `
const STOP = new Set(['yang', 'dan', 'atau', 'ini', 'itu', 'kak', 'dong', 'sih', 'aja', 'ada', 'apa', 'bisa', 'ga', 'gak', 'nggak', 'ya', 'di', 'ke', 'untuk', 'saya', 'aku', 'min'])
const tokens = (s) => normalize(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w))
const scopedSessionId = (sessionId, userId) =>
  createHash('sha256').update(`${userId ?? 'guest'}:${sessionId}`).digest('hex')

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
    const faq = await matchFaq(text)
    if (faq) {
      reply = { reply: faq.answer, source: 'rule', faqId: faq.id, ...(faq.escalate && waUrl(settings) && { whatsappUrl: waUrl(settings) }) }
    } else if (aiConfigured()) {
      const history = (await query('SELECT role, message AS text FROM chat_logs WHERE session_id = $1 ORDER BY id DESC LIMIT 6', [sessionKey])).rows.reverse()
      const started = Date.now()
      try {
        const out = await callService(process.env.AI_SERVICE_URL, null, '/chat', {
          pesan: text.slice(0, 500),
          session_id: sessionKey,
        }, AI_TIMEOUT_MS)
        if (typeof out?.jawaban !== 'string' || !out.jawaban) throw new Error('Jawaban kosong dari layanan AI')
        await logInference({ userId: req.user?.id, kind: 'chat', input: { pesan: text.slice(0, 500) }, output: out, source: 'ai-service', latencyMs: Date.now() - started })
        reply = { reply: out.jawaban, source: 'ai' }
      } catch (err) {
        await logInference({ userId: req.user?.id, kind: 'chat', input: { pesan: text.slice(0, 500) }, source: 'ai-service', latencyMs: Date.now() - started, error: err.message })
        reply = ruleFallback(settings, true)
      }
    } else {
      reply = ruleFallback(settings)
    }
  }

  await logTurn(sessionKey, req.user?.id, text, reply)
  res.json({ status: 'success', data: { sessionId, ...reply, quickReplies: QUICK_REPLIES } })
})
