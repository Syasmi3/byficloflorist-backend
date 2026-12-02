import { query } from '../db/pool.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings } from '../services/settings.js'
import { aiConfigured, callService, logInference } from '../services/ai.js'
import { expireOverdueOrders } from '../services/orders.js'
import { orderWindow } from '../utils/time.js'

const STATUS_LABEL = {
  pending_payment: 'Waiting for payment',
  awaiting_verification: 'Payment proof received, waiting for verification',
  payment_rejected: 'Payment proof rejected, please upload a new one',
  processing: 'Payment verified, your order is being prepared',
  ready: 'Ready',
  completed: 'Completed',
  expired: 'Expired (payment not received in time)',
  cancelled: 'Cancelled',
}

const QUICK_REPLIES = ['How do I order?', 'Cut-off time', 'Delivery areas', 'Check my order status', 'Talk to admin']

const ORDER_NO = /\bBF-?(\d{8})(\d{4})\b/i
const normalize = (s) => ` ${s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ')} `
const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'do', 'does', 'i', 'you', 'to', 'of', 'in', 'on', 'for', 'my', 'can', 'how', 'what', 'and', 'or', 'it', 'be'])
const tokens = (s) => normalize(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w))

const fill = (text, s) =>
  text.replaceAll('{{cutoff}}', `${String(s.cutoff_hour).padStart(2, '0')}:00 WIB`).replaceAll('{{whatsapp}}', s.whatsapp_number)

const waUrl = (s, text = 'Hello by.Ficlo, I need help with my order.') => `https://wa.me/${s.whatsapp_number}?text=${encodeURIComponent(text)}`

async function statusReply(user, raw, settings) {
  if (!user) {
    return { reply: 'Please sign in first so I can check the status of your order.', source: 'rule', requiresLogin: true }
  }
  await expireOverdueOrders()
  const number = `BF-${raw[1]}${raw[2]}`
  const { rows } = await query('SELECT * FROM orders WHERE order_number = $1 AND user_id = $2', [number, user.id])
  if (!rows[0]) {
    return { reply: `I couldn't find order ${number} under your account. Please double-check the number, or contact our admin.`, source: 'rule', whatsappUrl: waUrl(settings) }
  }
  const o = rows[0]
  return {
    reply: `Order ${o.order_number}: ${STATUS_LABEL[o.status]}. Total Rp ${o.total.toLocaleString('id-ID')}, scheduled for ${o.delivery_date}.`,
    source: 'rule',
    orderId: o.id,
  }
}

async function matchFaq(text) {
  const { rows } = await query('SELECT * FROM faqs ORDER BY sort_order')
  const norm = normalize(text)
  const words = new Set(tokens(text))
  let best = null
  for (const f of rows) {
    let score = 0
    for (const k of f.keywords) if (norm.includes(` ${k.toLowerCase()} `) || norm.includes(k.toLowerCase())) score += 3
    for (const w of tokens(f.question)) if (words.has(w)) score += 1
    if (!best || score > best.score) best = { faq: f, score }
  }
  return best && best.score >= 3 ? best.faq : null
}

export const faqs = asyncHandler(async (_req, res) => {
  const s = await getSettings()
  const { rows } = await query('SELECT id, question, answer FROM faqs ORDER BY sort_order')
  res.json({ status: 'success', data: { items: rows.map((f) => ({ ...f, answer: fill(f.answer, s) })), quickReplies: QUICK_REPLIES } })
})

async function logTurn(sessionId, userId, userText, reply) {
  try {
    await query(
      `INSERT INTO chat_logs (session_id, user_id, role, message, source) VALUES ($1,$2,'user',$3,NULL), ($1,$2,'bot',$4,$5)`,
      [sessionId, userId ?? null, userText, reply.reply, reply.source]
    )
  } catch (err) {
    console.error('[chat] gagal mencatat log:', err.message)
  }
}

export const message = asyncHandler(async (req, res) => {
  const { message: text, sessionId } = req.body
  const settings = await getSettings()
  const norm = normalize(text)
  let reply

  const orderNo = text.match(ORDER_NO)
  if (orderNo) {
    reply = await statusReply(req.user, orderNo, settings)
  } else if (/\b(admin|human|whatsapp|wa|operator|cs)\b/.test(norm)) {
    reply = { reply: 'Sure! You can chat with our admin directly on WhatsApp.', source: 'handoff', whatsappUrl: waUrl(settings) }
  } else if (/(order|pesanan).*(status)|(status|track|check).*(order|pesanan)/.test(norm)) {
    reply = { reply: 'Please send me your order number (for example BF-202612010001) and I will check it for you.', source: 'rule' }
  } else {
    const faq = await matchFaq(text)
    if (faq) {
      const win = orderWindow(settings.cutoff_hour)
      const extra = /cut.?off|same.?day|deadline/i.test(`${faq.id} ${faq.question}`)
        ? ` (Right now it is ${win.afterCutoff ? 'after' : 'before'} the cut-off.)` : ''
      reply = { reply: fill(faq.answer, settings) + extra, source: 'rule', faqId: faq.id }
    } else if (aiConfigured()) {
      const history = (await query('SELECT role, message AS text FROM chat_logs WHERE session_id = $1 ORDER BY id DESC LIMIT 6', [sessionId])).rows.reverse()
      const started = Date.now()
      try {
        const out = await callService(process.env.AI_SERVICE_URL, process.env.AI_SERVICE_KEY, '/chat', { message: text, history, userId: req.user?.id })
        if (typeof out?.answer !== 'string' || !out.answer) throw new Error('Empty answer from AI service')
        await logInference({ userId: req.user?.id, kind: 'chat', input: { message: text }, output: out, source: 'ai-service', latencyMs: Date.now() - started })
        reply = { reply: out.answer, source: 'ai', ...(out.handoff && { whatsappUrl: waUrl(settings) }) }
      } catch (err) {
        await logInference({ userId: req.user?.id, kind: 'chat', input: { message: text }, source: 'ai-service', latencyMs: Date.now() - started, error: err.message })
        reply = { reply: "Sorry, I can't answer that right now. Our admin can help you on WhatsApp.", source: 'handoff', whatsappUrl: waUrl(settings), degraded: true }
      }
    } else {
      reply = { reply: "I'm not sure about that one. Our admin can help you on WhatsApp.", source: 'handoff', whatsappUrl: waUrl(settings) }
    }
  }

  await logTurn(sessionId, req.user?.id, text, reply)
  res.json({ status: 'success', data: { sessionId, ...reply, quickReplies: QUICK_REPLIES } })
})
