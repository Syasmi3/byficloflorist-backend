import pg from 'pg'
import { env } from '../config/env.js'

// DATE (tanpa jam) dibaca sebagai string 'YYYY-MM-DD' agar tidak bergeser oleh zona waktu.
pg.types.setTypeParser(1082, (v) => v)

// Di Vercel (serverless) tiap instance cukup 1-3 koneksi; pakai connection string "pooler" dari Neon.
export const pool = new pg.Pool({
  connectionString: env.databaseUrl,
  ssl: env.databaseSsl ? { rejectUnauthorized: false } : undefined,
  max: process.env.VERCEL ? 3 : 10,
  idleTimeoutMillis: 10_000,
})

export const query = (text, params) => pool.query(text, params)

// Jalankan beberapa query dalam satu transaksi (otomatis ROLLBACK bila error).
export async function withTx(fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
