import nodemailer from 'nodemailer'
import { env } from '../config/env.js'

let transporter
const getTransporter = () => {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.port === 465,
      auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
    })
  }
  return transporter
}

// "Nama <email@x.com>" -> { name, email }
function parseFrom(from) {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  return m ? { name: m[1].trim() || undefined, email: m[2].trim() } : { email: from.trim() }
}

// Kirim lewat API HTTP Brevo (port 443), jadi tidak terblokir di hosting yang menutup SMTP.
async function sendViaBrevo({ to, subject, text, html, attachments }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: parseFrom(env.smtp.from),
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
      ...(attachments?.length && {
        attachment: attachments.map((a) => ({ name: a.filename, content: a.content.toString('base64') })),
      }),
    }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Brevo gagal (${res.status}): ${detail.slice(0, 300)}`)
  }
}

export const emailConfigured = () => Boolean(process.env.BREVO_API_KEY || env.smtp.host)

// Pengirim email generik. Tanpa konfigurasi: di dev dicetak ke terminal, di production error.
export async function sendMail({ to, subject, text, html, attachments }) {
  if (process.env.BREVO_API_KEY) return sendViaBrevo({ to, subject, text, html, attachments })
  if (!env.smtp.host) {
    if (env.isProd) throw new Error('Email belum dikonfigurasi di production (isi BREVO_API_KEY atau SMTP_*)')
    console.log(`\n📧 [DEV] Email ke ${to}: ${subject}\n${text}\n`)
    return
  }
  await getTransporter().sendMail({ from: env.smtp.from, to, subject, text, html, attachments })
}

const shell = (inner) => `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px">
  <h2 style="color:#2d6a4f;margin:0 0 12px">by.Ficlo Florist</h2>${inner}</div>`

const COPY = {
  register: { subject: 'Verify your by.Ficlo account', intro: 'Use this code to verify your email and finish creating your account.' },
  reset: { subject: 'Reset your by.Ficlo password', intro: 'Use this code to reset your password.' },
}

export async function sendOtpEmail({ to, code, purpose }) {
  const { subject, intro } = COPY[purpose]
  const text = `${intro}\n\nYour code: ${code}\n\nThis code expires in 10 minutes. If you did not request it, you can ignore this email.`
  const html = shell(`<p>${intro}</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:700;margin:20px 0">${code}</p>
      <p style="color:#666;font-size:13px">This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>`)
  // OTP wajib terkirim: kalau gagal biarkan error naik supaya user tahu.
  return sendMail({ to, subject, text, html })
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// Email notifikasi pesanan. Kegagalan email tidak boleh menggagalkan aksi utama -> dicatat saja.
export async function sendOrderEmail({ to, title, body, attachments }) {
  try {
    await sendMail({
      to,
      subject: `${title} | by.Ficlo`,
      text: `${body}\n\nby.Ficlo Florist`,
      html: shell(`<h3 style="margin:0 0 8px">${escapeHtml(title)}</h3><p>${escapeHtml(body)}</p>`),
      attachments,
    })
    return true
  } catch (err) {
    console.error('[mail] gagal kirim email pesanan:', err.message)
    return false
  }
}
