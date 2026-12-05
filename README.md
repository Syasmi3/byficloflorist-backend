# by.Ficlo Florist: Backend (REST API)

Express 5 + PostgreSQL (Neon), validasi Joi, JWT. Base URL `/api/v1`. Tim A26-CS005, Asah 2026.
**Ikut desain Figma** (project plan hanya gambaran). Dokumentasi endpoint per halaman Figma: [`docs/API-UNTUK-FE.md`](docs/API-UNTUK-FE.md).

## Isi
- **Auth**: daftar + OTP email, login, lupa/reset password, profil, ganti kata sandi, login khusus admin.
- **Katalog**: filter kategori/harga/warna/ukuran/ketersediaan, urutan, rating, terjual, varian ukuran (S/M/L), ulasan, wishlist.
- **Keranjang, alamat tersimpan, ongkir per zona, tambahan checkout**.
- **Pesanan**: cut-off WIB, jam kirim, kode unik, bukti transfer (nama pengirim + tanggal), verifikasi/tolak, kirim (resi), selesai, struk PDF, notifikasi lonceng + email dari template.
- **Admin**: dashboard, pesanan, produk (galeri foto), inventaris & stok, pengaturan toko, zona ongkir, template email, laporan penjualan.
- **Game Create Your Bouquet**: item dari inventaris, simpan/edit/hapus desain (layout + thumbnail), checkout dari desain + jasa rangkai.
- **Chatbot** (20 intent dataset tim AI + eskalasi WhatsApp + cek status pesanan) dan **rekomendasi** (cadangan berbasis aturan; siap disambung ke layanan DS/AI).

## Aturan bisnis
- **Cut-off**: sebelum `cutoffHour` (default 14.00 WIB) boleh dijadwalkan hari ini, sesudahnya mulai besok. Jam kirim yang sudah lewat hari ini ditolak.
- **Stok terkunci** saat pesanan dibuat (UPDATE bersyarat → aman dari pesanan serentak) dan **dikembalikan** saat Ditolak / Kedaluwarsa / Dibatalkan. Bukti yang diunggah ulang mengunci stok lagi.
- **Kedaluwarsa otomatis** setelah `paymentDeadlineHours` (default 24 jam). Dicek "malas" setiap pesanan dibaca/dibuat, jadi **tidak butuh cron** di Vercel. Pengingat bayar dikirim 2 jam sebelum batas.
- **Kode unik** (default Rp 1–999) ditambahkan ke total; bisa dimatikan/diatur admin. Pratinjau checkout mencadangkan kode lewat `quoteToken` agar sama dengan halaman pembayaran.
- **Ongkir per zona** (diatur admin, bukan API kurir). Zona dicocokkan dari teks "Kecamatan / Kota".
- **Pendapatan** di dashboard/laporan = pesanan berstatus **Selesai**.
- **Struk** `BF-YYYYMMDDXXXX` hanya bisa dibuka setelah pembayaran terverifikasi; dikirim otomatis ke email.
- **Layanan AI/DS**: FE tidak memanggilnya langsung. Backend jadi perantara, menyimpan riwayat (`ai_inference_logs`), dan punya cadangan bila layanan mati. Kontrak usulan ada di `src/services/ai.js`.

## Jalankan lokal
```bash
npm install
cp .env.example .env     # isi DATABASE_URL, JWT_SECRET (>= 32 karakter), ADMIN_EMAIL, ADMIN_PASSWORD
npm run migrate          # aman dijalankan berulang
npm run seed             # produk, 20 FAQ (dataset AI), template email, zona ongkir, tambahan, item game, akun admin
npm run dev              # http://localhost:3000
npm test                 # 22 tes end-to-end: pakai database KHUSUS tes, jangan database produksi
```
Tanpa email dikonfigurasi, kode OTP & isi email dicetak di terminal (hanya development).

## Memperbarui backend yang sudah ter-deploy
1. Salin file ke repo (timpa yang lama), lalu **hapus file lama yang sudah tidak dipakai**: `test/e2e.test.js`, `data/faqs.seed.json`, `src/controllers/admin.js`. Setelah itu `npm install`.
2. `npm run migrate` lalu `npm run seed` **ke database Neon** (dari komputermu, dengan `DATABASE_URL` Neon). Keduanya aman diulang dan tidak menghapus pesanan/produk. Migrasi mengubah status lama (`ready` → `shipped`, `payment_rejected` → `rejected`) dan batas bayar bawaan 6 jam → 24 jam.
3. `git push` → Vercel otomatis deploy ulang. Cek `/health`.
4. Login admin lalu isi **Pengaturan**: nomor rekening & nama pemilik, nomor WhatsApp admin, dan periksa tarif zona ongkir.

## Deploy ke Vercel
1. **Database**: Neon → connection string versi **pooled** → `npm run migrate && npm run seed`.
2. Vercel → *Add New Project* → import repo → Preset **Other** (`api/index.js` + `vercel.json` sudah disiapkan).
3. Environment Variables: `NODE_ENV=production`, `DATABASE_URL`, `DATABASE_SSL=true`, `JWT_SECRET`, `CORS_ORIGINS` (boleh wildcard preview: `https://byficlo-*.vercel.app`), `MAIL_FROM`, `BREVO_API_KEY`, `PUBLIC_API_URL`, dan nanti `AI_SERVICE_URL/KEY`, `DS_SERVICE_URL/KEY`.
4. FE: `VITE_API_BASE_URL=https://<backend>.vercel.app`, `VITE_USE_MOCK=false` → Redeploy.

**Batasan Vercel**
- Body request maksimal **4,5 MB** → FE harus mengompres foto bukti bayar sebelum unggah (target < 4 MB). Foto produk: satu file per request, maks 4 MB.
- Tidak ada disk permanen → bukti bayar & foto disimpan di Postgres (tabel `files`; bukti hanya bisa dibuka pemilik & admin).
- Rate limit per-instance (pengaman kasar saja).
