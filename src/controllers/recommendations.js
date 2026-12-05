import { query } from '../db/pool.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { callService, dsConfigured, logInference } from '../services/ai.js'
import { toProduct } from './products.js'

const SYNONYMS = {
  wisuda: ['graduation'], graduation: ['graduation'], toga: ['graduation'],
  'ulang tahun': ['birthday'], birthday: ['birthday'], anniversary: ['anniversary'], 'hari jadi': ['anniversary'],
  selamat: ['congratulations'], congratulations: ['congratulations'], congrats: ['congratulations'],
  mawar: ['roses'], rose: ['roses'], roses: ['roses'], matahari: ['sunflowers'], sunflower: ['sunflowers'], sunflowers: ['sunflowers'],
  pink: ['pink'], merah: ['red'], red: ['red'], hitam: ['black'], black: ['black'], kuning: ['yellow'], yellow: ['yellow'], hijau: ['green'], green: ['green'],
  pacar: ['for-her'], ibu: ['for-her'], mama: ['for-her'], her: ['for-her'], dia: ['for-her'], 'for her': ['for-her'], 'for him': ['for-him'], cowok: ['for-him'], ayah: ['for-him'],
}

const terms = (text) => {
  const t = ` ${text.toLowerCase()} `
  const out = new Set()
  for (const [word, mapped] of Object.entries(SYNONYMS)) if (t.includes(word)) mapped.forEach((m) => out.add(m))
  t.split(/[^a-z0-9-]+/).filter((w) => w.length > 2).forEach((w) => out.add(w))
  return out
}

// Cadangan berbasis aturan bila layanan Data Science mati/belum tersedia, supaya fitur tetap berfungsi.
async function ruleBased({ budget, theme, occasion }, limit = 5) {
  const { rows } = await query('SELECT * FROM products WHERE active AND stock > 0 AND price <= $1', [budget])
  const wanted = terms(`${theme} ${occasion}`)
  return rows
    .map((p) => {
      const haystack = new Set([...p.flower_type, ...p.occasion, ...p.color, ...p.recipient, ...terms(`${p.name} ${p.ingredients ?? ''}`)])
      const hits = [...wanted].filter((w) => haystack.has(w))
      const score = hits.length * 10 + (p.best_seller ? 3 : 0) + (p.price / budget) * 5
      return { p, hits, score }
    })
    .filter((x) => x.hits.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ p, hits, score }) => ({
      ...toProduct(p), score: Math.round(score * 10) / 10,
      reason: `Sesuai budget dan cocok dengan: ${hits.slice(0, 3).join(', ')}.`,
    }))
}

export const recommend = asyncHandler(async (req, res) => {
  const input = req.body
  const started = Date.now()
  let items = []
  let source = 'rules'
  let degraded = false

  if (dsConfigured()) {
    try {
      const out = await callService(process.env.DS_SERVICE_URL, process.env.DS_SERVICE_KEY, '/recommend', { ...input, topN: 5 })
      const ranked = Array.isArray(out?.items) ? out.items : []
      const ids = ranked.map((r) => r.productId)
      // Harga & stok SELALU dari database kita, bukan dari layanan DS.
      const { rows } = ids.length ? await query('SELECT * FROM products WHERE id = ANY($1::text[]) AND active AND stock > 0 AND price <= $2', [ids, input.budget]) : { rows: [] }
      const byId = new Map(rows.map((r) => [r.id, r]))
      items = ranked.filter((r) => byId.has(r.productId)).map((r) => ({ ...toProduct(byId.get(r.productId)), score: r.score ?? null, reason: r.reason ?? null }))
      source = 'ds-service'
      await logInference({ userId: req.user?.id, kind: 'recommendation', input, output: out, source, latencyMs: Date.now() - started })
    } catch (err) {
      degraded = true
      await logInference({ userId: req.user?.id, kind: 'recommendation', input, source: 'ds-service', latencyMs: Date.now() - started, error: err.message })
    }
  }

  if (!items.length) {
    items = await ruleBased(input)
    if (source !== 'ds-service' || degraded) {
      source = 'rules'
      await logInference({ userId: req.user?.id, kind: 'recommendation', input, output: { items: items.map((i) => i.id) }, source, latencyMs: Date.now() - started })
    }
  }

  res.json({
    status: 'success',
    data: {
      items, source, degraded,
      message: items.length ? null : 'Belum ada buket yang cocok untuk budget dan tema itu. Coba naikkan budget atau ganti tema.',
    },
  })
})
