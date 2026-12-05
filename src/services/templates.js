import { query } from '../db/pool.js'

// Template email bawaan (sesuai daftar di Pengaturan Toko pada Figma). Admin bisa mengubah isinya.
// Variabel: {nama_pelanggan} {nomor_pesanan} {total} {alasan} {catatan_kurir}
export const TEMPLATE_VARIABLES = ['nama_pelanggan', 'nomor_pesanan', 'total', 'alasan', 'catatan_kurir']

export const DEFAULT_TEMPLATES = [
  { key: 'payment_received', title: 'Pembayaran Diterima',
    subject: 'Pembayaran pesanan {nomor_pesanan} sudah kami terima',
    body: 'Halo {nama_pelanggan}, pembayaran sebesar {total} untuk pesanan {nomor_pesanan} sudah kami verifikasi. Struk digital terlampir di email ini. Pesananmu segera kami proses.' },
  { key: 'processing', title: 'Pesanan Diproses',
    subject: 'Pesanan {nomor_pesanan} sedang diproses',
    body: 'Halo {nama_pelanggan}, pesananmu sedang kami siapkan dengan sepenuh hati. Kami akan mengabari lagi saat pesanan dikirim.' },
  { key: 'shipped', title: 'Pesanan Dikirim',
    subject: 'Pesanan {nomor_pesanan} sedang dikirim',
    body: 'Halo {nama_pelanggan}, pesananmu sudah dikirim. Mohon pastikan ada yang menerima di alamat tujuan. {catatan_kurir}' },
  { key: 'completed', title: 'Pesanan Selesai',
    subject: 'Pesanan {nomor_pesanan} telah selesai',
    body: 'Halo {nama_pelanggan}, pesananmu telah selesai. Terima kasih sudah memesan di by.Ficlo, semoga bunganya membawa senyum!' },
  { key: 'payment_rejected', title: 'Pembayaran Ditolak',
    subject: 'Pembayaran pesanan {nomor_pesanan} perlu diperiksa ulang',
    body: 'Halo {nama_pelanggan}, bukti pembayaran untuk pesanan {nomor_pesanan} belum dapat kami verifikasi. Alasan: {alasan}. Silakan unggah ulang bukti transfer yang sesuai.' },
  { key: 'expired', title: 'Pesanan Kedaluwarsa',
    subject: 'Pesanan {nomor_pesanan} kedaluwarsa',
    body: 'Halo {nama_pelanggan}, pesanan {nomor_pesanan} kedaluwarsa karena pembayaran belum kami terima sebelum batas waktu. Silakan buat pesanan baru kapan saja.' },
]

export const rupiah = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`

export async function getTemplate(key) {
  const { rows } = await query('SELECT * FROM email_templates WHERE key = $1', [key])
  if (rows[0]) return rows[0]
  const d = DEFAULT_TEMPLATES.find((t) => t.key === key)
  return d ? { ...d, enabled: true } : null
}

export function render(text, vars) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m)).replace(/[ \t]+\n/g, '\n').trim()
}
