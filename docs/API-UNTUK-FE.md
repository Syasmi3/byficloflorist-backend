# API by.Ficlo untuk Frontend: dipetakan per halaman Figma

Base URL: `https://<backend>.vercel.app/api/v1`. Semua respons sukses: `{ status: "success", data: ... }`.
Error: `{ status: "fail", message, code?, errors?: [{ field, message }] }` (pesan Indonesia, kecuali `/auth` yang Inggris).
Token: header `Authorization: Bearer <token>` (dari `/auth/login`). 🔒 = wajib login, 🛡️ = wajib admin.

## Customer

### Landing & Katalog (publik)
| Kebutuhan | Endpoint |
|---|---|
| Daftar + filter | `GET /products?search&category=hand-bouquet,bloom-box&minPrice&maxPrice&color=pink,red&size=s,m,l&availability=in-stock&sort=newest\|popular\|rating\|price-asc\|price-desc&page&limit` |
| Hitungan filter (angka di sebelah checkbox) | `data.facets` ikut di respons daftar: `category`, `color`, `size`, `availability`, `priceRange{min,max}` |
| Kategori | `GET /products/categories` → `[{value,label,count}]` |
| Kartu produk | `id, name, category, categoryLabel, ingredients, price, priceFrom, originalPrice, discountPercent, image, images[], rating{average,count}, sold, bestSeller, stock, variants[]` |

### Detail Produk
- `GET /products/:id` (token opsional) → semua field kartu + `description`, `variants[{key,label,stems,price,stock}]`, `color[]`, `wishlisted`, `related[4]` ("Rekomendasi Bunga Lainnya").
- `GET /products/:id/reviews?page&limit` → `summary{average,count,distribution{5..1}}`, `items[{name,rating,comment,variantLabel,color,createdAt}]`, `canReview`.
- `POST /products/:id/reviews` 🔒 `{rating 1-5, comment}`. Hanya bila ada pesanan **Selesai** berisi produk ini, satu ulasan per pesanan (403 `REVIEW_NOT_ALLOWED` bila tidak).
- Wishlist 🔒: `GET /wishlist`, `POST /wishlist/:productId`, `DELETE /wishlist/:productId`.
- **Add to Cart**: `POST /cart/items` 🔒 `{productId, variantKey?, color?, qty}`. Produk berukuran wajib `variantKey` (400 `VARIANT_REQUIRED`). **Buy Now**: langsung kirim `items` ke `POST /orders`.

### My Cart 🔒
- `GET /cart` → `items[{id,name,image,variantLabel,color,qty,unitPrice,lineTotal,available,statusLabel("Stok tersedia"|"Stok belum tersedia")}]`, `summary{count,subtotal,unavailableCount}`. Subtotal **tidak** menghitung item yang stoknya belum tersedia.
- `PATCH /cart/items/:id {qty}`, `DELETE /cart/items/:id`, `DELETE /cart`.

### Detail Pesanan (checkout) 🔒
1. `GET /orders/checkout-info` (publik) → `deliverySlots[]`, `minDate`, `maxDate`, `afterCutoff` (banner "Pesanan masuk setelah 14.00 WIB dijadwalkan untuk hari berikutnya"), `zones[]`, `addOns[{id,name,price,available}]`, `assemblyFee`, `whatsapp`.
2. Alamat: `GET/POST /addresses`, `PATCH/DELETE /addresses/:id` (`{label,recipientName,phone,street,districtCity,postalCode,landmark,isDefault}`).
3. Ongkir langsung: `POST /shipping/quote {districtCity}` → `{zone{name,area,fee}, fee}` atau 422 `AREA_NOT_SERVED`.
4. **Ringkasan Pembayaran**: `POST /orders/preview` dengan body yang sama seperti buat pesanan → `summary{subtotal, addOns[], addOnsTotal, assemblyFee, shipping{fee,zoneName,area,status}, uniqueCode, total}`, `issues[]` (stok), `quoteToken`. **Kirim `quoteToken` itu saat `POST /orders`** supaya kode unik sama dengan yang tampil di ringkasan.
5. **Lanjut ke Pembayaran**: `POST /orders`
   ```json
   { "items":[{"productId":"..","variantKey":"m","color":"pink","qty":1}], "fromCart":false, "designId":null,
     "addOns":[{"id":1}], "deliveryMethod":"delivery",
     "addressId":"<uuid>"  // ATAU isi manual: recipientName, recipientPhone, address, districtCity, postalCode, landmark
     , "saveAddress":false, "deliveryDate":"2026-12-10", "deliverySlot":"13:00–15:00",
     "cardMessage":"Selamat ulang tahun!", "note":"kurangi baby's breath", "quoteToken":"..." }
   ```
   `fromCart:true` = pakai isi keranjang (item stok habis dilewati, keranjang dikosongkan). `deliveryMethod:"pickup"` = ambil sendiri (tanpa alamat/ongkir).

### Pembayaran via Transfer BCA 🔒
- Data halaman: `GET /orders/:id` → `paymentInstructions{bankName,accountNumber,accountName,amount,deadline}` (hitung mundur dari `deadline`; muncul hanya saat status `pending_payment`/`rejected`), `summary`, `status`.
- **Kirim Bukti Pembayaran**: `POST /orders/:id/payment-proof` (multipart): `proof` (JPG/PNG/PDF ≤5 MB), `senderName`, `transferDate` (YYYY-MM-DD).
  ⚠️ Vercel membatasi body 4,5 MB: **kompres gambar di FE sebelum unggah** (target < 4 MB).
- Lihat bukti: `GET /orders/:id/payment-proof` (fetch dengan token → blob; bukan `<img src>` langsung).

### Bukti Pembayaran Diterima / My Orders / Track Your Order 🔒
- Beranda: `GET /me/dashboard` → `greetingName`, `cart{count,subtotal}`, `runningOrders{count,processingCount}`, `needPayment{count,nearestDeadline}`, `designs{count}`, `recentOrders[]` (kartu).
- Daftar: `GET /orders?status=pending_payment,rejected&page&limit` → kartu: `orderNumber, status, statusLabel, progress{step,total,steps[]}, firstItem{name,image,variantLabel}, itemCount, recipientName, deliveryDate, deliverySlot, total, paymentDeadline, receiptAvailable`.
- Detail: `GET /orders/:id` → + `items[]`, `summary`, `delivery`, `recipient`, `cardMessage`, `payment{status,senderName,transferDate,rejectReason,rejectNote}`, `timeline[{status,statusLabel,note,actor,at}]`.
- Stepper 5 langkah (Pesanan Dibuat → Menunggu Verifikasi → Diproses → Dalam Pengiriman → Selesai): pakai `progress`.
- Batalkan (sebelum unggah bukti): `POST /orders/:id/cancel`.
- Struk: `GET /orders/:id/receipt` (PDF; `?download=1`), `GET /orders/:id/receipt/data` (JSON halaman Struk Digital), `POST /orders/:id/receipt/email`. Baru tersedia setelah verifikasi (409 `RECEIPT_NOT_AVAILABLE`).
- Cek via nomor (chatbot): `GET /orders/lookup/BF-202612010001`.
- Notifikasi (lonceng) 🔒: `GET /notifications` → `{items[{title,body,kind,read,createdAt}], unread}`, `POST /notifications/:id/read`, `POST /notifications/read-all`. Pengingat "Segera selesaikan pembayaran" muncul otomatis 2 jam sebelum batas.

### Custom Bouquet & Game 🔒/publik
- `GET /game/items` (publik) → `items[{id,name,category,gameType,price,stock,image,assetKey}]`, `types[]`, `assemblyFee`. Item habis/nonaktif otomatis tidak muncul. `assetKey` = nama berkas gambar di game (mis. `main-mawar`).
- Simpan: `POST /game/designs` `{name, items:[{itemId,qty}], layout:{...bebas}, thumbnail:"data:image/png;base64,..."}`. `layout` disimpan apa adanya (posisi, rotasi, pembungkus, teks kartu) agar bisa **Edit**.
- `GET /game/designs` → `[{id,name,thumbnail,summary:"5 bunga · 2 filler · 1 wrap · 1 pita",counts,price,assemblyFee,total,allAvailable,statusLabel,layout}]`.
- Edit: `PUT /game/designs/:id` (isi sama seperti simpan). Hapus: `DELETE /game/designs/:id`.
- **Checkout**: `POST /orders` dengan `designId` (jasa rangkai otomatis ditambahkan; stok item dikunci).

### Chatbot & Rekomendasi
- `POST /chat/message {message, sessionId?}` (token opsional) → `reply, source("rule"|"ai"|"handoff"), faqId?, whatsappUrl?, requiresLogin?, quickReplies[]`.
- `GET /faqs` → 20 intent dari dataset tim AI.
- `POST /recommendations {budget, theme, occasion}` → `items[produk + reason]`, `source`, `degraded`, `message`.

### Akun
`GET/PATCH /auth/me {name, phone}`, `POST /auth/change-password {currentPassword, password}`.

## Admin 🛡️ (login lewat `POST /auth/admin/login`; non-admin = 403 "Akses ditolak")

| Halaman Figma | Endpoint |
|---|---|
| Dashboard | `GET /admin/overview` → `cards{totalOrders,awaitingVerification,totalRevenue,totalProducts,lowStockProducts,outOfStockProducts}`, `recentOrders[4]`, `topProducts[3]`, `salesRecap{weekly{series[7]},monthly{series[4]}}`, `lowStock[]`, `cutoffHour` |
| Pesanan (daftar) | `GET /admin/orders?status=awaiting_verification&q&from&to&page&limit` → `items[]`, `counts{all,pending_payment,awaiting_verification,processing,shipped,completed,rejected,expired}` (angka di tab), `cards` |
| Detail Pesanan | `GET /admin/orders/:id` → `payment{senderName,transferDate,uploadedAt,file{name,mime,sizeBytes}}`, `customer`, `timeline` (dengan `actor`), `rejectReasons[]` |
| Verifikasi | `POST /admin/orders/:id/verify` |
| Tolak (modal) | `POST /admin/orders/:id/reject {reasonCode: amount_mismatch\|unreadable\|wrong_account\|invalid\|other, note}` (note wajib) |
| Ubah ke Dikirim | `POST /admin/orders/:id/ship {courierNote?}` |
| Tandai Selesai | `POST /admin/orders/:id/complete` |
| Struk Digital | `GET /orders/:id/receipt/data`, `/receipt` (PDF), `POST /orders/:id/receipt/email` |
| Produk (daftar) | `GET /admin/products?q&category&status=available\|low\|out\|hidden&sort&page&limit` → `items[]` + `stats{total,available,low,out}` |
| Tambah/Ubah Produk | `POST /admin/products`, `PATCH /admin/products/:id` `{name,category,price,originalPrice,description,stock,minStock,active,color[],variants[]}`; foto: `POST /admin/products/:id/images` (multipart `image`, satu per request, maks 6), `DELETE /admin/products/:id/images/:index`; hapus: `DELETE /admin/products/:id` |
| Inventaris & Stok | `GET /admin/inventory?q&status&page&limit` → `items[{stock,locked,sold,minStock,status,active,showInGame}]` + `stats{total,available,low,out}`; `POST`, `PATCH /:id`, `POST /:id/adjust {delta}` (tombol − / +), `DELETE /:id` (409 `ITEM_LOCKED` bila dikunci), `POST /:id/image` (PNG/WebP) |
| Laporan | `GET /admin/reports/sales?granularity=daily\|monthly&from&to` → `cards{totalRevenue,completedOrders,averageOrder,rejectedOrExpired}`, `series[{period,orders,revenue,topProduct}]`, `topProducts[]` |
| Pengaturan → Umum | `GET/PUT /admin/settings` (`bankName,accountNumber,accountName,whatsappNumber,whatsappEnabled`), `GET /admin/email-templates`, `PUT /admin/email-templates/:key {subject,body,enabled}` (variabel: `{nama_pelanggan} {nomor_pesanan} {total} {alasan} {catatan_kurir}`) |
| Pengaturan → Operasional | `PUT /admin/settings` (`cutoffHour,paymentDeadlineHours,deliverySlots[],assemblyFee,assemblyFeeEnabled,uniqueCodeEnabled,uniqueCodeMin,uniqueCodeMax`), zona: `GET/POST /admin/shipping-zones`, `PATCH/DELETE /admin/shipping-zones/:id` |
| Tambahan checkout | `GET/POST /admin/add-ons`, `PATCH/DELETE /admin/add-ons/:id` (belum ada halamannya di Figma) |
| Lonceng admin | `GET /notifications` (pesanan baru, bukti bayar masuk, stok menipis/habis, pesanan kedaluwarsa) |

## Status pesanan
`pending_payment` Menunggu Pembayaran → `awaiting_verification` Menunggu Verifikasi → `processing` Diproses → `shipped` Dikirim → `completed` Selesai.
Cabang: `rejected` Ditolak (pelanggan bisa unggah ulang), `expired` Kedaluwarsa, `cancelled` Dibatalkan.
Aturan stok: terkunci saat pesanan dibuat; dikembalikan saat **Ditolak / Kedaluwarsa / Dibatalkan**; dikunci lagi bila bukti diunggah ulang (409 `OUT_OF_STOCK` bila sudah habis).
