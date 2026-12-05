import { query } from '../db/pool.js'
import { AppError } from '../utils/AppError.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getSettings, toSettings, toZone } from '../services/settings.js'
import { DEFAULT_TEMPLATES, TEMPLATE_VARIABLES } from '../services/templates.js'

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data })
const notFound = (what) => new AppError(`${what} tidak ditemukan.`, 404, { code: 'NOT_FOUND' })

export const getSettingsHandler = asyncHandler(async (_req, res) => ok(res, toSettings(await getSettings())))

const settingsColumns = {
  bankName: 'bank_name', accountNumber: 'bca_account_number', accountName: 'bca_account_name', whatsappNumber: 'whatsapp_number',
  whatsappEnabled: 'whatsapp_enabled', cutoffHour: 'cutoff_hour', paymentDeadlineHours: 'payment_deadline_hours', deliverySlots: 'delivery_slots',
  assemblyFee: 'assembly_fee', assemblyFeeEnabled: 'assembly_fee_enabled', uniqueCodeEnabled: 'unique_code_enabled',
  uniqueCodeMin: 'unique_code_min', uniqueCodeMax: 'unique_code_max',
}

export const updateSettings = asyncHandler(async (req, res) => {
  const sets = []
  const params = []
  for (const [key, col] of Object.entries(settingsColumns)) {
    if (req.body[key] !== undefined) {
      let v = req.body[key]
      if (['accountNumber', 'accountName'].includes(key)) v = v || null
      if (key === 'deliverySlots') v = JSON.stringify(v)
      params.push(v)
      sets.push(`${col} = $${params.length}${key === 'deliverySlots' ? '::jsonb' : ''}`)
    }
  }
  const cur = await getSettings()
  const min = req.body.uniqueCodeMin ?? cur.unique_code_min
  const max = req.body.uniqueCodeMax ?? cur.unique_code_max
  if (min > max) throw new AppError('Rentang kode unik tidak valid.', 400, { code: 'VALIDATION_ERROR', errors: [{ field: 'uniqueCodeMin', message: 'Rentang kode unik tidak valid.' }] })
  const { rows } = await query(`UPDATE store_settings SET ${sets.join(', ')}, updated_at = now() WHERE id = 1 RETURNING *`, params)
  ok(res, toSettings(rows[0]))
})

/* ================================================================== zona */

export const listZones = asyncHandler(async (_req, res) => ok(res, { items: (await query('SELECT * FROM shipping_zones ORDER BY sort_order, id')).rows.map(toZone) }))

export const createZone = asyncHandler(async (req, res) => {
  const b = req.body
  const next = (await query('SELECT COALESCE(max(sort_order),0)+1 AS n FROM shipping_zones')).rows[0].n
  const { rows } = await query('INSERT INTO shipping_zones (name, area, keywords, fee, active, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [b.name, b.area, b.keywords, b.fee, b.active, next])
  ok(res, toZone(rows[0]), 201)
})

export const updateZone = asyncHandler(async (req, res) => {
  const cols = { name: 'name', area: 'area', keywords: 'keywords', fee: 'fee', active: 'active' }
  const sets = []
  const params = [req.params.id]
  for (const [k, c] of Object.entries(cols)) if (req.body[k] !== undefined) { params.push(req.body[k]); sets.push(`${c} = $${params.length}`) }
  const { rows } = await query(`UPDATE shipping_zones SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)
  if (!rows[0]) throw notFound('Zona')
  ok(res, toZone(rows[0]))
})

export const deleteZone = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM shipping_zones WHERE id = $1', [req.params.id])
  if (!rowCount) throw notFound('Zona')
  res.json({ status: 'success', message: 'Zona dihapus. Pesanan lama tetap memakai tarif saat dibuat.' })
})

/* ========================================================= template email */

export const listTemplates = asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT * FROM email_templates')
  const byKey = new Map(rows.map((r) => [r.key, r]))
  ok(res, {
    items: DEFAULT_TEMPLATES.map((d) => {
      const t = byKey.get(d.key) ?? { ...d, enabled: true }
      return { key: d.key, title: d.title, subject: t.subject, body: t.body, enabled: t.enabled }
    }),
    variables: TEMPLATE_VARIABLES,
  })
})

export const updateTemplate = asyncHandler(async (req, res) => {
  const d = DEFAULT_TEMPLATES.find((t) => t.key === req.params.key)
  if (!d) throw notFound('Template')
  const cur = (await query('SELECT * FROM email_templates WHERE key = $1', [d.key])).rows[0] ?? { ...d, enabled: true }
  const b = req.body
  // hanya variabel yang dikenal yang boleh dipakai (salah ketik ketahuan di sini, bukan di email pelanggan)
  const used = [...`${b.subject ?? ''} ${b.body ?? ''}`.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
  const bad = used.filter((v) => !TEMPLATE_VARIABLES.includes(v))
  if (bad.length) {
    const message = `Variabel tidak dikenal: ${[...new Set(bad)].map((v) => `{${v}}`).join(', ')}.`
    throw new AppError(message, 400, { code: 'VALIDATION_ERROR', errors: [{ field: 'body', message }] })
  }
  const { rows } = await query(
    `INSERT INTO email_templates (key, title, subject, body, enabled) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (key) DO UPDATE SET subject = $3, body = $4, enabled = $5 RETURNING *`,
    [d.key, d.title, b.subject ?? cur.subject, b.body ?? cur.body, b.enabled ?? cur.enabled])
  ok(res, { key: d.key, title: d.title, subject: rows[0].subject, body: rows[0].body, enabled: rows[0].enabled })
})
