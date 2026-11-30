# by.Ficlo Florist: Backend (REST API)

Express + PostgreSQL. Kontrak API mengikuti frontend (`/api/v1/...`).

## Endpoint yang sudah ada

| Method | Path | Keterangan |
|---|---|---|
| POST | `/api/v1/auth/register` | `{ email, password }` → kirim OTP 5 digit ke email |
| POST | `/api/v1/auth/verify-otp` | `purpose: "register"` → `{ token, user }`; `"reset"` → `{ resetToken }` |
| POST | `/api/v1/auth/resend-otp` | cooldown 60 detik |
| POST | `/api/v1/auth/login` | `{ email, password }` → `{ token, user }` |
| POST | `/api/v1/auth/forgot-password` | selalu 200 (anti user-enumeration) |
| POST | `/api/v1/auth/reset-password` | `{ email, resetToken, password }` |
| GET  | `/api/v1/auth/me` | butuh `Authorization: Bearer <token>` |
| GET  | `/api/v1/products` | search, category, flowerType, occasion, color, recipient, availability, sort, page, limit + `facets` |
| GET  | `/api/v1/products/:id` | detail produk |

Keamanan: password di-hash bcrypt, OTP di-hash (HMAC) + kedaluwarsa 10 menit + maks 5 percobaan, reset token sekali pakai (15 menit), validasi Joi, rate limit, helmet, CORS whitelist.

## Jalankan lokal

```bash
npm install
cp .env.example .env      # lalu isi DATABASE_URL & JWT_SECRET
npm run migrate           # bikin tabel
npm run seed              # isi 29 produk (+ akun admin bila ADMIN_EMAIL/ADMIN_PASSWORD diisi)
npm run dev               # http://localhost:3000
```

Database cepat: pakai **Neon** (gratis, tanpa install) → salin connection string ke `DATABASE_URL` dan set `DATABASE_SSL=true`.
Atau Postgres lokal / `docker run -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=byficlo postgres:16`.

Tanpa `SMTP_HOST`, kode OTP **dicetak di terminal backend** (mode dev). Untuk email sungguhan isi SMTP_* (Gmail App Password, Brevo, atau Resend SMTP).

## Deploy (gratis)

1. **Database**: Neon → ambil connection string.
2. **Backend**: Render (Web Service) → Build `npm install`, Start `npm start`. Isi env dari `.env.example`
   (`NODE_ENV=production`, `DATABASE_SSL=true`, `JWT_SECRET` ≥ 32 karakter, `CORS_ORIGINS=https://<frontend>.vercel.app`, SMTP_*).
   Jalankan sekali dari komputer: `npm run migrate && npm run seed` dengan `DATABASE_URL` Neon.
3. **Frontend (Vercel)**: Settings → Environment Variables → `VITE_API_BASE_URL=https://<backend>.onrender.com`, `VITE_USE_MOCK=false` → **Redeploy**.

> Render free tier tidur saat idle, request pertama bisa lambat ±30–50 detik.
