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
