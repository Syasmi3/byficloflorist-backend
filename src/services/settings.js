import { query } from '../db/pool.js'

export const getSettings = async (db = { query }) => (await db.query('SELECT * FROM store_settings WHERE id = 1')).rows[0]

// Bentuk untuk API (camelCase). Ongkir tidak ada di sini: tarif ada di zona (shipping_zones).
export const toSettings = (s) => ({
  bankName: s.bank_name,
  accountNumber: s.bca_account_number,
  accountName: s.bca_account_name,
  whatsappNumber: s.whatsapp_number,
  whatsappEnabled: s.whatsapp_enabled,
  cutoffHour: s.cutoff_hour,
  paymentDeadlineHours: s.payment_deadline_hours,
  deliverySlots: s.delivery_slots,
  assemblyFee: s.assembly_fee,
  assemblyFeeEnabled: s.assembly_fee_enabled,
  uniqueCodeEnabled: s.unique_code_enabled,
  uniqueCodeMin: s.unique_code_min,
  uniqueCodeMax: s.unique_code_max,
})

/* ------------------------------------------------------------------ zona */

export const toZone = (z) => ({ id: z.id, name: z.name, area: z.area, keywords: z.keywords, fee: z.fee, active: z.active })

export const listZones = async ({ onlyActive = false } = {}) =>
  (await query(`SELECT * FROM shipping_zones ${onlyActive ? 'WHERE active' : ''} ORDER BY sort_order, id`)).rows

// Kata kunci zona: diisi admin, atau diturunkan dari teks "Area" (mis. "Bogor dan Bekasi" -> bogor, bekasi).
export function zoneKeywords(zone) {
  if (zone.keywords?.length) return zone.keywords.map((k) => k.toLowerCase())
  return zone.area
    .toLowerCase()
    .replace(/\b(dan sekitar|dan|lainnya|sekitar)\b/g, ',')
    .split(/[,/&]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2)
}

// Cocokkan teks "Kecamatan / Kota" dengan zona. Kata kunci terpanjang menang (mis. "cimanggis" mengalahkan "depok").
export function matchZone(text, zones) {
  const t = ` ${String(text ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ')} `
  let best = null
  for (const z of zones) {
    for (const k of zoneKeywords(z)) {
      const kk = k.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
      if (kk && t.includes(` ${kk} `) && (!best || kk.length > best.len)) best = { zone: z, len: kk.length }
    }
  }
  return best?.zone ?? null
}

/* ------------------------------------------------------------- tambahan */

export const toAddOn = (a) => ({ id: a.id, name: a.name, price: a.price, image: a.image, stock: a.stock, active: a.active, available: a.active && (a.stock === null || a.stock > 0) })
export const listAddOns = async ({ onlyActive = false } = {}) =>
  (await query(`SELECT * FROM add_ons ${onlyActive ? 'WHERE active' : ''} ORDER BY sort_order, id`)).rows
