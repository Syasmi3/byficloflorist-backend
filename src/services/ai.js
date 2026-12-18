import { query } from '../db/pool.js'

/*
 * Chatbot AI mengikuti docs/ai-chatbot-contract.md:
 *
 * Rekomendasi  POST {DS_SERVICE_URL}/recommend
 *   Header : Authorization: Bearer {DS_SERVICE_KEY}
 *   Body   : { budget: number, theme: string, occasion: string, topN: number }
 *   200    : { items: [{ productId: string, score?: number, reason?: string }] }
 *
 * Frontend TIDAK memanggil layanan ini langsung; semua lewat backend ini (API key aman di server).
 */

const TIMEOUT_MS = 10_000

export async function callService(baseUrl, key, path, body, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`${baseUrl.trim().replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`Service responded ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export const aiConfigured = () => Boolean(process.env.AI_SERVICE_URL?.trim())
export const dsConfigured = () => Boolean(process.env.DS_SERVICE_URL?.trim())

// Simpan riwayat inferensi (berhasil maupun gagal) ke database.
export async function logInference({ userId, kind, input, output, source, latencyMs, error }) {
  try {
    await query(
      'INSERT INTO ai_inference_logs (user_id, kind, input, output, source, latency_ms, error) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [userId ?? null, kind, JSON.stringify(input), output ? JSON.stringify(output) : null, source, latencyMs ?? null, error ?? null]
    )
  } catch (err) {
    console.error('[ai] gagal mencatat log inferensi:', err.message)
  }
}
