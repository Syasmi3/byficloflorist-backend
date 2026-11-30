import fs from 'node:fs'
import { pool } from '../src/db/pool.js'

const sql = fs.readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8')
await pool.query(sql)
console.log('✅ Migrasi selesai')
await pool.end()
