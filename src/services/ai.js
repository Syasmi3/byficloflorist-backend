import { query } from '../db/pool.js'

/*
 * KONTRAK DENGAN TIM GEN AI & DATA SCIENCE (usulan, sesuaikan lalu sepakati bersama):
 *
 * Chatbot AI   POST {AI_SERVICE_URL}/chat
 *   Header : Authorization: Bearer {AI_SERVICE_KEY}
 *   Body   : { message: string, history: [{ role: "user"|"bot", text }], userId?: string }
 *   200    : { answer: string, handoff?: boolean, outOfScope?: boolean }
 *
 * Rekomendasi  POST {DS_SERVICE_URL}/recommend
 *   Header : Authorization: Bearer {DS_SERVICE_KEY}
 *   Body   : { budget: number, theme: string, occasion: string, topN: number }
 *   200    : { items: [{ productId: string, score?: number, reason?: string }] }
 *
 * Frontend TIDAK memanggil layanan ini langsung; semua lewat backend ini (API key aman di server).
 */

const TIMEOUT_MS = 10_000

export async function callService(baseUrl, key, path, body) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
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

export const aiConfigured = () => Boolean(process.env.AI_SERVICE_URL)
export const dsConfigured = () => Boolean(process.env.DS_SERVICE_URL)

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
