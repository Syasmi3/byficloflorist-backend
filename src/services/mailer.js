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

const COPY = {
  register: { subject: 'Verify your by.Ficlo account', intro: 'Use this code to verify your email and finish creating your account.' },
  reset: { subject: 'Reset your by.Ficlo password', intro: 'Use this code to reset your password.' },
}

// "Nama <email@x.com>" -> { name, email }
function parseFrom(from) {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  return m ? { name: m[1].trim() || undefined, email: m[2].trim() } : { email: from.trim() }
}

// Kirim lewat API HTTP Brevo (port 443), jadi tidak terblokir di hosting gratis yang menutup SMTP.
async function sendViaBrevo({ to, subject, text, html }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: parseFrom(env.smtp.from),
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Brevo gagal (${res.status}): ${detail.slice(0, 300)}`)
  }
}

export async function sendOtpEmail({ to, code, purpose }) {
  const { subject, intro } = COPY[purpose]
  const text = `${intro}\n\nYour code: ${code}\n\nThis code expires in 10 minutes. If you did not request it, you can ignore this email.`

  const html = `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px">
      <h2 style="color:#2d6a4f;margin:0 0 12px">by.Ficlo Florist</h2>
      <p>${intro}</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:700;margin:20px 0">${code}</p>
      <p style="color:#666;font-size:13px">This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>
    </div>`

  if (process.env.BREVO_API_KEY) return sendViaBrevo({ to, subject, text, html })

  // Mode dev tanpa email: tampilkan kode di terminal supaya tetap bisa dites.
  if (!env.smtp.host) {
    if (env.isProd) throw new Error('Email belum dikonfigurasi di production (isi BREVO_API_KEY atau SMTP_*)')
    console.log(`\n📧 [DEV] OTP ${purpose} untuk ${to}: ${code}\n`)
    return
  }

  await getTransporter().sendMail({ from: env.smtp.from, to, subject, text, html })
}