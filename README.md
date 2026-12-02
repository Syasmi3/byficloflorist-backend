# by.Ficlo Florist: Backend (REST API)

Express 5 + PostgreSQL (Neon), validasi Joi, JWT. Base URL: `/api/v1`. Tim A26-CS005, Asah 2026.

## Endpoint

**Auth**: `POST /auth/register`, `/auth/verify-otp`, `/auth/resend-otp`, `/auth/login`, `/auth/forgot-password`, `/auth/reset-password`, `GET/PATCH /auth/me`, `POST /auth/change-password`

**Katalog (publik)**: `GET /products` (search, category, flowerType, occasion, color, recipient, availability, sort, page, limit + facets), `GET /products/:id`

**Pesanan (login)**
| Method | Path | Keterangan |
|---|---|---|
| GET | `/orders/checkout-info` | publik: cut-off, tanggal paling awal, ongkir, rekening BCA |
| POST | `/orders` | `{ items:[{productId,qty}] \| designId, deliveryMethod, recipientName, recipientPhone, address, deliveryDate, note }` |
| GET | `/orders`, `/orders/:id` | milik sendiri (admin bisa semua); berisi `timeline` status |
| GET | `/orders/lookup/:number` | cek status dengan nomor `BF-YYYYMMDDXXXX` (untuk chatbot) |
| POST | `/orders/:id/payment-proof` | multipart field `proof` (JPG/PNG/PDF) |
| GET | `/orders/:id/payment-proof` | hanya pemilik & admin |
| POST | `/orders/:id/cancel` | sebelum unggah bukti |
| GET | `/orders/:id/receipt[?download=1]` | struk PDF, hanya setelah verifikasi |
| POST | `/orders/:id/receipt/email` | kirim struk ke email |
| GET/POST | `/notifications`, `/notifications/read-all`, `/notifications/:id/read` | lonceng |

**Game**: `GET /game/items` (publik, hanya stok > 0), `POST/GET /game/designs`, `GET/DELETE /game/designs/:id` (login). Checkout: `POST /orders` dengan `designId`.

**Chatbot & rekomendasi**: `GET /faqs`, `POST /chat/message` `{message, sessionId}`, `POST /recommendations` `{budget, theme, occasion}`

**Admin** (role `admin`): `GET /admin/overview`, `GET /admin/orders`, `GET /admin/orders/:id`, `POST /admin/orders/:id/verify | reject {reason} | status {ready|completed} | cancel`, CRUD `/admin/products` (+ `POST /admin/products/:id/image`), CRUD `/admin/inventory`, `GET/PUT /admin/settings`, `GET /admin/reports/sales?granularity=daily|monthly&from&to`

Error selalu `{ status:"fail", message, code?, errors?:[{field,message}] }`. Status pesanan: `pending_payment → awaiting_verification → processing → ready → completed` (cabang: `payment_rejected`, `expired`, `cancelled`).

## Aturan bisnis yang diterapkan
- **Cut-off**: sebelum jam `cutoff_hour` (default 14, WIB) boleh dijadwalkan hari ini, sesudahnya mulai besok.
- **Stok terkunci** saat pesanan dibuat (UPDATE bersyarat, aman dari pesanan serentak) dan **dilepas** saat dibatalkan/kedaluwarsa.
- **Kedaluwarsa otomatis**: pesanan belum bayar melewati `payment_deadline_hours` (default 6) menjadi `expired`. Dicek "malas" setiap pesanan dibaca/dibuat, jadi tidak butuh proses cron.
- **Kode unik** 1–999 ditambahkan ke total; bukti bayar ditolak → pelanggan unggah ulang (batas bayar diperpanjang).
- **Struk** `BF-YYYYMMDDXXXX` baru bisa dibuka setelah verifikasi, dikirim otomatis ke email.
- **Layanan AI/DS**: frontend tidak memanggilnya langsung. Backend jadi perantara, menyimpan riwayat inferensi (`ai_inference_logs`) dan punya cadangan berbasis aturan bila layanan mati.

## Jalankan lokal
```bash
npm install
cp .env.example .env     # isi DATABASE_URL, JWT_SECRET (>= 32 karakter), ADMIN_EMAIL, ADMIN_PASSWORD
npm run migrate          # aman dijalankan berulang
npm run seed             # 29 produk, FAQ, akun admin (SEED_DEMO=true untuk item game contoh)
npm run dev              # http://localhost:3000
npm test                 # tes end-to-end: pakai database KHUSUS tes, jangan database produksi
```
Tanpa email dikonfigurasi, kode OTP & isi email dicetak di terminal (hanya development).

## Deploy ke Vercel
1. **Database**: Neon → salin connection string (pilih versi **pooled**) → jalankan dari komputer: `npm run migrate && npm run seed` dengan `DATABASE_URL` itu.
2. Vercel → *Add New Project* → import repo backend. Framework: *Other*. Tidak perlu build command (`api/index.js` + `vercel.json` sudah disiapkan).
3. Environment Variables (Settings → Environment Variables):
   `NODE_ENV=production`, `DATABASE_URL`, `DATABASE_SSL=true`, `JWT_SECRET`, `CORS_ORIGINS=https://byficloflorist-frontend.vercel.app` (boleh wildcard preview: `https://byficloflorist-frontend-*.vercel.app`), `MAIL_FROM`, `BREVO_API_KEY`, `PUBLIC_API_URL=https://<backend>.vercel.app`, dan nanti `AI_SERVICE_URL/KEY`, `DS_SERVICE_URL/KEY`.
4. Redeploy. Cek `https://<backend>.vercel.app/health`.
5. Frontend (Vercel): `VITE_API_BASE_URL=https://<backend>.vercel.app`, `VITE_USE_MOCK=false` → Redeploy.

**Batasan Vercel yang perlu diketahui**
- Body request maksimal **4,5 MB**. Batas bukti bayar di plan 5 MB, jadi frontend harus **mengompres gambar** sebelum unggah (target < 4 MB).
- Tidak ada disk permanen, jadi bukti bayar & foto produk disimpan di Postgres (tabel `files`, bukti hanya bisa dibuka pemilik & admin).
- Rate limit bersifat per-instance (pengaman kasar saja).

## Checklist Tech Stack (bukti di repo ini)
| Butir | Status | Bukti |
|---|---|---|
| Arsitektur decoupled (FE & BE terpisah, via Axios) | ✅ | repo FE + BE, `src/app.js` |
| RESTful API Express `/api/v1/resource` | ✅ | `src/routes/*` |
| Penyimpanan persisten | ✅ | PostgreSQL, `src/db/schema.sql` |
| Validasi Schema (Joi) | ✅ | `src/validators/*` |
| Penanganan kegagalan dengan pesan jelas | ✅ | `src/middleware/errorHandler.js`, cadangan AI/DS |
| Backend sebagai penghubung AI/DS, API key di server | ✅ kode siap, ⏳ menunggu URL layanan | `src/services/ai.js` |
| Riwayat inferensi Gen AI ke database | ✅ | tabel `ai_inference_logs` |
| Hasil DS tampil di FE | ⏳ FE + data tim DS | `POST /recommendations`, `GET /admin/reports/sales` |
| Kontrak API disepakati dengan tim AI/DS | ⏳ | usulan di komentar `src/services/ai.js` |
| Deploy ke free tier | ⏳ ikuti langkah di atas | – |
