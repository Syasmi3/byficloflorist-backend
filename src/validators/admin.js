import Joi from 'joi'

const need = (label) => ({ 'string.empty': `${label} wajib diisi.`, 'any.required': `${label} wajib diisi.`, 'string.min': `${label} terlalu pendek.`, 'string.max': `${label} terlalu panjang.` })
const num = (label, extra = {}) => ({ 'number.base': `${label} harus berupa angka.`, 'number.integer': `${label} harus berupa bilangan bulat.`, 'number.min': `${label} tidak boleh negatif.`, 'any.required': `${label} wajib diisi.`, ...extra })

const tags = () => Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20)
const imageUrl = Joi.string().trim().max(500).allow('', null)
const ymd = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/)

/* ------------------------------------------------------------- produk */
const variant = Joi.object({
  key: Joi.string().trim().lowercase().pattern(/^[a-z0-9-]{1,20}$/).required(),
  label: Joi.string().trim().min(1).max(30).required(),
  stems: Joi.number().integer().min(1).max(1000).allow(null),
  price: Joi.number().integer().min(0).max(100_000_000).required(),
  stock: Joi.number().integer().min(0).max(100000).required(),
})

const product = {
  name: Joi.string().trim().min(2).max(120),
  category: Joi.string().trim().lowercase().pattern(/^[a-z0-9-]{2,50}$/).messages({ 'string.pattern.base': 'Kategori tidak valid.' }),
  ingredients: Joi.string().trim().max(500).allow('', null),
  description: Joi.string().trim().max(2000).allow('', null),
  price: Joi.number().integer().min(0).max(100_000_000).messages(num('Harga')),
  originalPrice: Joi.number().integer().min(0).max(100_000_000).allow(null),
  image: imageUrl,
  flowerType: tags(), occasion: tags(), color: tags(), recipient: tags(),
  stock: Joi.number().integer().min(0).max(100000).messages(num('Stok')),
  minStock: Joi.number().integer().min(0).max(1000).messages(num('Ambang minimum stok')),
  bestSeller: Joi.boolean(),
  active: Joi.boolean(),
  variants: Joi.array().items(variant).max(6).unique('key'),
}

export const createProductSchema = Joi.object({
  ...product,
  id: Joi.string().trim().pattern(/^[a-z0-9-]+$/i).max(60),
  name: product.name.required().messages(need('Nama produk')),
  category: product.category.required().messages(need('Kategori')),
  price: product.price.required().messages(num('Harga')),
  stock: product.stock.default(0),
  minStock: product.minStock.default(3),
  bestSeller: product.bestSeller.default(false),
  active: product.active.default(true),
  flowerType: tags().default([]), occasion: tags().default([]), color: tags().default([]), recipient: tags().default([]),
})
export const updateProductSchema = Joi.object(product).min(1)

export const listAdminProductsSchema = Joi.object({
  q: Joi.string().trim().max(80).allow('').default(''),
  category: Joi.string().trim().lowercase().max(50).allow('').default(''),
  status: Joi.string().valid('', 'available', 'low', 'out', 'hidden').default(''),
  sort: Joi.string().valid('newest', 'price-asc', 'price-desc', 'name-asc', 'stock-asc').default('newest'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(10),
})

/* ---------------------------------------------------------- inventaris */
export const INVENTORY_CATEGORIES = {
  'Bunga fresh': 'main', 'Bunga artificial': 'main', 'Bunga pengisi': 'fill', Daun: 'leaf', Pembungkus: 'wrapping', Pita: 'ribbon', Aksesori: 'acc',
}
const inventory = {
  name: Joi.string().trim().min(2).max(100),
  category: Joi.string().valid(...Object.keys(INVENTORY_CATEGORIES)).messages({ 'any.only': 'Pilih kategori yang tersedia.' }),
  gameType: Joi.string().valid('main', 'fill', 'leaf', 'wrapping', 'paper', 'ribbon', 'acc'),
  price: Joi.number().integer().min(0).max(10_000_000).messages(num('Harga satuan')),
  stock: Joi.number().integer().min(0).max(100000).messages(num('Stok')),
  minStock: Joi.number().integer().min(0).max(1000).messages(num('Ambang minimum')),
  image: imageUrl,
  assetKey: Joi.string().trim().max(60).allow('', null),
  active: Joi.boolean(),
}
export const createInventorySchema = Joi.object({
  ...inventory,
  name: inventory.name.required().messages(need('Nama item')),
  category: inventory.category.required().messages(need('Kategori')),
  price: inventory.price.required().messages(num('Harga satuan')),
  stock: inventory.stock.default(0),
  minStock: inventory.minStock.default(5),
  active: inventory.active.default(true),
})
export const updateInventorySchema = Joi.object(inventory).min(1)
export const adjustStockSchema = Joi.object({ delta: Joi.number().integer().min(-1000).max(1000).invalid(0).required() })
export const listInventorySchema = Joi.object({
  q: Joi.string().trim().max(80).allow('').default(''),
  status: Joi.string().valid('', 'available', 'low', 'out').default(''),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(10),
})

/* ------------------------------------------------------ pengaturan toko */
export const settingsSchema = Joi.object({
  bankName: Joi.string().trim().max(40),
  accountNumber: Joi.string().trim().pattern(/^[\d ]{6,30}$/).allow('', null).messages({ 'string.pattern.base': 'Nomor rekening hanya boleh berisi angka.' }),
  accountName: Joi.string().trim().max(80).allow('', null),
  whatsappNumber: Joi.string().trim().pattern(/^62\d{8,13}$/).messages({ 'string.pattern.base': 'Nomor WhatsApp harus diawali 62 (contoh: 62812xxxxxxx).' }),
  whatsappEnabled: Joi.boolean(),
  cutoffHour: Joi.number().integer().min(0).max(23).messages(num('Cut-off')),
  paymentDeadlineHours: Joi.number().integer().min(1).max(72).messages(num('Batas waktu bayar')),
  deliverySlots: Joi.array().items(Joi.string().trim().pattern(/^\d{1,2}:\d{2}\s?[–-]\s?\d{1,2}:\d{2}$/).messages({ 'string.pattern.base': 'Format jam kirim: 10:00–12:00' })).min(1).max(8),
  assemblyFee: Joi.number().integer().min(0).max(1_000_000).messages(num('Tarif jasa rangkai')),
  assemblyFeeEnabled: Joi.boolean(),
  uniqueCodeEnabled: Joi.boolean(),
  uniqueCodeMin: Joi.number().integer().min(0).max(9999),
  uniqueCodeMax: Joi.number().integer().min(1).max(9999),
}).min(1).custom((v, h) => (v.uniqueCodeMin !== undefined && v.uniqueCodeMax !== undefined && v.uniqueCodeMin > v.uniqueCodeMax ? h.message('Rentang kode unik tidak valid.') : v))

export const zoneSchema = Joi.object({
  name: Joi.string().trim().min(2).max(30).required().messages(need('Nama zona')),
  area: Joi.string().trim().min(2).max(120).required().messages(need('Area')),
  keywords: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20).default([]),
  fee: Joi.number().integer().min(0).max(1_000_000).required().messages(num('Tarif')),
  active: Joi.boolean().default(true),
})
export const updateZoneSchema = Joi.object({
  name: zoneSchema.extract('name').optional(), area: zoneSchema.extract('area').optional(),
  keywords: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20),
  fee: Joi.number().integer().min(0).max(1_000_000).messages(num('Tarif')), active: Joi.boolean(),
}).min(1)

export const addOnSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).required().messages(need('Nama tambahan')),
  price: Joi.number().integer().min(0).max(10_000_000).required().messages(num('Harga')),
  image: imageUrl,
  stock: Joi.number().integer().min(0).max(100000).allow(null),
  active: Joi.boolean().default(true),
})
export const updateAddOnSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80), price: Joi.number().integer().min(0).max(10_000_000).messages(num('Harga')),
  image: imageUrl, stock: Joi.number().integer().min(0).max(100000).allow(null), active: Joi.boolean(),
}).min(1)

export const templateSchema = Joi.object({
  subject: Joi.string().trim().min(3).max(200).messages(need('Subjek')),
  body: Joi.string().trim().min(5).max(2000).messages(need('Isi pesan')),
  enabled: Joi.boolean(),
}).min(1)

/* ------------------------------------------------------------- laporan */
export const reportSchema = Joi.object({
  granularity: Joi.string().valid('daily', 'monthly').default('daily'),
  from: ymd, to: ymd,
})
