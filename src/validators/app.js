import Joi from 'joi'

export const designSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).required().messages({ 'string.empty': 'Beri nama desainmu.', 'any.required': 'Beri nama desainmu.', 'string.min': 'Nama desain terlalu pendek.' }),
  items: Joi.array()
    .items(Joi.object({ itemId: Joi.string().guid().required(), qty: Joi.number().integer().min(1).max(50).required() }))
    .min(1).max(60).required().messages({ 'array.min': 'Tambahkan minimal satu item ke buketmu.', 'any.required': 'Tambahkan minimal satu item ke buketmu.' }),
  // Tata letak (posisi, rotasi, ukuran, pembungkus, teks kartu) disimpan apa adanya agar desain bisa dibuka & diedit lagi.
  layout: Joi.object().unknown(true).default({}),
  // Gambar pratinjau (data URL) untuk kartu "Custom Bouquet Tersimpan".
  thumbnail: Joi.string().max(200_000).pattern(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).allow('', null)
    .messages({ 'string.pattern.base': 'Format gambar pratinjau tidak valid.', 'string.max': 'Gambar pratinjau terlalu besar.' }),
})

export const chatSchema = Joi.object({
  message: Joi.string().trim().min(1).max(500).required().messages({ 'string.empty': 'Tulis pesanmu dulu ya.', 'any.required': 'Tulis pesanmu dulu ya.', 'string.max': 'Pesan terlalu panjang (maksimal 500 karakter).' }),
  sessionId: Joi.string().trim().max(64).default(() => `s-${Math.random().toString(36).slice(2, 10)}`),
})

export const recommendSchema = Joi.object({
  budget: Joi.number().integer().min(10000).max(100_000_000).required().messages({
    'any.required': 'Isi budget kamu dulu ya.', 'number.base': 'Budget harus berupa angka.', 'number.min': 'Budget minimal Rp 10.000.', 'number.max': 'Budget terlalu besar.',
  }),
  theme: Joi.string().trim().max(60).allow('').default(''),
  occasion: Joi.string().trim().max(60).allow('').default(''),
}).custom((v, helpers) => (!v.theme && !v.occasion ? helpers.error('any.custom') : v))
  .messages({ 'any.custom': 'Isi tema atau acaranya dulu ya (misalnya wisuda).' })

export const updateMeSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).allow('', null),
  phone: Joi.string().trim().pattern(/^(\+62|62|0)8\d{7,12}$/).allow('', null).messages({ 'string.pattern.base': 'Nomor HP tidak valid (contoh: 0812xxxxxxx).' }),
}).min(1)

/* ---- keranjang, alamat, ongkir ---- */
export const addCartSchema = Joi.object({
  productId: Joi.string().trim().max(60).required(),
  variantKey: Joi.string().trim().lowercase().max(20).allow('', null).default(''),
  color: Joi.string().trim().max(30).allow('', null).default(''),
  qty: Joi.number().integer().min(1).max(20).default(1),
})
export const updateCartSchema = Joi.object({ qty: Joi.number().integer().min(1).max(20).required() })

const phoneRule = Joi.string().trim().pattern(/^(\+62|62|0)8\d{7,12}$/).messages({ 'string.pattern.base': 'Nomor WhatsApp tidak valid (contoh: 0812xxxxxxx).' })
const addressFields = {
  label: Joi.string().trim().max(30),
  recipientName: Joi.string().trim().min(2).max(80),
  phone: phoneRule,
  street: Joi.string().trim().min(5).max(300),
  districtCity: Joi.string().trim().min(2).max(120),
  postalCode: Joi.string().trim().pattern(/^\d{5}$/).allow('').messages({ 'string.pattern.base': 'Kode pos harus 5 digit.' }),
  landmark: Joi.string().trim().max(120).allow(''),
  isDefault: Joi.boolean(),
}
const need = (label) => ({ 'string.empty': `${label} wajib diisi.`, 'any.required': `${label} wajib diisi.`, 'string.min': `${label} terlalu pendek.` })
export const createAddressSchema = Joi.object({
  ...addressFields,
  label: addressFields.label.default('Rumah'),
  recipientName: addressFields.recipientName.required().messages(need('Nama penerima')),
  phone: addressFields.phone.required().messages({ ...need('Nomor WhatsApp penerima'), 'string.pattern.base': 'Nomor WhatsApp tidak valid (contoh: 0812xxxxxxx).' }),
  street: addressFields.street.required().messages(need('Alamat lengkap')),
  districtCity: addressFields.districtCity.required().messages(need('Kecamatan / kota')),
  postalCode: addressFields.postalCode.default(''),
  landmark: addressFields.landmark.default(''),
})
export const updateAddressSchema = Joi.object(addressFields).min(1)

export const quoteSchema = Joi.object({
  districtCity: Joi.string().trim().max(120).allow('').default(''),
  zoneId: Joi.number().integer(),
}).or('districtCity', 'zoneId')
