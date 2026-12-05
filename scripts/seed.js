import fs from 'node:fs'
import bcrypt from 'bcryptjs'
import { pool } from '../src/db/pool.js'
import { DEFAULT_TEMPLATES } from '../src/services/templates.js'

const products = JSON.parse(
  fs.readFileSync(new URL('../data/products.seed.json', import.meta.url), 'utf8')
)

for (const p of products) {
  await pool.query(
    `INSERT INTO products (id, name, category, ingredients, price, image, flower_type, occasion, color, recipient, stock, best_seller)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (id) DO UPDATE SET
       name=$2, category=$3, ingredients=$4, price=$5, image=$6, flower_type=$7,
       occasion=$8, color=$9, recipient=$10, best_seller=$12, updated_at=now()`,
    [p.id, p.name, p.category, p.ingredients, p.price, p.image, p.flowerType, p.occasion, p.color, p.recipient, p.stock, p.bestSeller]
  )
}
console.log(`✅ ${products.length} produk di-seed`)

// FAQ chatbot: 20 intent dari dataset tim AI (data/faqs.ai.json). Aman dijalankan berulang.
const faqs = JSON.parse(fs.readFileSync(new URL('../data/faqs.ai.json', import.meta.url), 'utf8'))
await pool.query("DELETE FROM faqs WHERE id NOT LIKE 'int-%'") // buang FAQ awal lama yang bukan dari dataset AI
for (const f of faqs) {
  await pool.query(
    `INSERT INTO faqs (id, category, question, variations, keywords, answer, escalate, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET category=$2, question=$3, variations=$4, keywords=$5, answer=$6, escalate=$7, active=$8`,
    [f.id, f.category, f.question, f.variations, f.keywords, f.answer, f.escalate, f.active]
  )
}
console.log(`✅ ${faqs.length} FAQ di-seed (dataset tim AI)`)

// Template email: hanya dibuat bila belum ada (tidak menimpa hasil edit admin).
for (const t of DEFAULT_TEMPLATES) {
  await pool.query(
    'INSERT INTO email_templates (key, title, subject, body) VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO NOTHING',
    [t.key, t.title, t.subject, t.body]
  )
}
console.log(`✅ ${DEFAULT_TEMPLATES.length} template email siap`)

// Zona tarif ongkir awal (dari Figma > Pengaturan Toko > Operasional). Admin bisa mengubahnya kapan saja.
if ((await pool.query('SELECT count(*)::int AS n FROM shipping_zones')).rows[0].n === 0) {
  const zones = [
    ['Zona 1', 'Cimanggis, Depok', ['cimanggis'], 10000],
    ['Zona 2', 'Depok dan sekitar', ['depok'], 15000],
    ['Zona 3', 'Jakarta Selatan dan Timur', ['jakarta selatan', 'jaksel', 'jakarta timur', 'jaktim'], 25000],
    ['Zona 4', 'Bogor dan Bekasi', ['bogor', 'bekasi'], 30000],
    ['Zona 5', 'Jabodetabek lainnya', ['jakarta pusat', 'jakarta barat', 'jakarta utara', 'jakarta', 'tangerang', 'jabodetabek'], 40000],
  ]
  let i = 0
  for (const [name, area, keywords, fee] of zones) {
    await pool.query('INSERT INTO shipping_zones (name, area, keywords, fee, sort_order) VALUES ($1,$2,$3,$4,$5)', [name, area, keywords, fee, ++i])
  }
  console.log(`✅ ${zones.length} zona ongkir dibuat`)
}

// Tambahan checkout awal (dari Figma > halaman Detail Pesanan).
if ((await pool.query('SELECT count(*)::int AS n FROM add_ons')).rows[0].n === 0) {
  const addOns = [['Boneka Mini Bear', 45000], ['Kartu Ucapan Premium', 15000], ['Lampu LED Fairy', 30000]]
  let i = 0
  for (const [name, price] of addOns) await pool.query('INSERT INTO add_ons (name, price, sort_order) VALUES ($1,$2,$3)', [name, price, ++i])
  console.log(`✅ ${addOns.length} tambahan checkout dibuat`)
}

// Item game Create Your Bouquet: nama, kategori, dan harga dari data tim DS (game-items.seed.json).
// Stok awal hanya angka sementara agar game bisa dicoba; admin menyesuaikannya di Inventaris & Stok.
if ((await pool.query('SELECT count(*)::int AS n FROM inventory_items')).rows[0].n === 0) {
  const items = JSON.parse(fs.readFileSync(new URL('../data/game-items.seed.json', import.meta.url), 'utf8'))
  const stock = Number(process.env.SEED_GAME_STOCK ?? 30)
  for (const it of items) {
    await pool.query(
      'INSERT INTO inventory_items (name, category, game_type, price, stock, min_stock, asset_key) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [it.name, it.category, it.gameType, it.price, stock, 5, it.assetKey]
    )
  }
  console.log(`✅ ${items.length} item game dibuat (stok awal ${stock} masing-masing, ganti di Inventaris)`)
}

// Akun admin dibuat dari env (JANGAN hardcode password di repo).
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env
if (ADMIN_EMAIL && ADMIN_PASSWORD) {
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 12)
  await pool.query(
    `INSERT INTO users (email, password_hash, role, verified)
     VALUES (lower($1), $2, 'admin', TRUE)
     ON CONFLICT (lower(email)) DO UPDATE SET role='admin', verified=TRUE, password_hash=$2`,
    [ADMIN_EMAIL, hash]
  )
  console.log(`✅ Admin siap: ${ADMIN_EMAIL}`)
} else {
  console.log('ℹ️  ADMIN_EMAIL/ADMIN_PASSWORD tidak diset, akun admin dilewati')
}
await pool.end()
