import fs from 'node:fs'
import bcrypt from 'bcryptjs'
import { pool } from '../src/db/pool.js'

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

// FAQ awal untuk chatbot rule-based (tim DS bisa memperbaruinya lewat file data/faqs.seed.json).
const faqs = JSON.parse(fs.readFileSync(new URL('../data/faqs.seed.json', import.meta.url), 'utf8'))
for (const f of faqs) {
  await pool.query(
    `INSERT INTO faqs (id, question, answer, keywords) VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO UPDATE SET question=$2, answer=$3, keywords=$4`,
    [f.id, f.question, f.answer, f.keywords]
  )
}
console.log(`✅ ${faqs.length} FAQ di-seed`)

// Item game CONTOH untuk development (SEED_DEMO=true). Harga/stok asli harus dari admin by.Ficlo.
if (process.env.SEED_DEMO === 'true') {
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM inventory_items')
  if (rows[0].n === 0) {
    const demo = [
      ['Pink Rose (stem)', 'flower', 15000, 30, 'pink'], ['Red Rose (stem)', 'flower', 15000, 30, 'red'],
      ['Sunflower (stem)', 'flower', 20000, 12, 'yellow'], ["Baby's Breath", 'filler', 10000, 25, 'white'],
      ['Black Wrapping', 'wrapping', 20000, 15, 'black'], ['Pink Wrapping', 'wrapping', 20000, 15, 'pink'],
      ['Satin Ribbon', 'ribbon', 8000, 40, 'pink'],
    ]
    for (const [name, type, price, stock, color] of demo) {
      await pool.query('INSERT INTO inventory_items (name, type, price, stock, color) VALUES ($1,$2,$3,$4,$5)', [name, type, price, stock, color])
    }
    console.log(`✅ ${demo.length} item inventaris contoh dibuat (DEMO)`)
  }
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
