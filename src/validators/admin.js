import Joi from 'joi'

const tags = Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20).default([])
const image = Joi.string().trim().max(500).allow('', null)

const product = {
  name: Joi.string().trim().min(2).max(120),
  category: Joi.string().trim().lowercase().max(50),
  ingredients: Joi.string().trim().max(500).allow('', null),
  price: Joi.number().integer().min(0).max(100_000_000),
  image,
  flowerType: tags, occasion: tags, color: tags, recipient: tags,
  stock: Joi.number().integer().min(0).max(100000),
  minStock: Joi.number().integer().min(0).max(1000),
  bestSeller: Joi.boolean(),
}

export const createProductSchema = Joi.object({
  ...product,
  id: Joi.string().trim().pattern(/^[a-z0-9-]+$/i).max(60),
  name: product.name.required(),
  category: product.category.required(),
  price: product.price.required(),
  stock: product.stock.default(0),
  minStock: product.minStock.default(3),
  bestSeller: product.bestSeller.default(false),
})

export const updateProductSchema = Joi.object({
  ...product,
  flowerType: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20),
  occasion: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20),
  color: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20),
  recipient: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20),
}).min(1)

const inventory = {
  name: Joi.string().trim().min(2).max(100),
  type: Joi.string().valid('flower', 'filler', 'wrapping', 'ribbon', 'extra'),
  price: Joi.number().integer().min(0).max(10_000_000),
  stock: Joi.number().integer().min(0).max(100000),
  minStock: Joi.number().integer().min(0).max(1000),
  image,
  color: Joi.string().trim().max(40).allow('', null),
  active: Joi.boolean(),
}
export const createInventorySchema = Joi.object({
  ...inventory,
  name: inventory.name.required(),
  price: inventory.price.required(),
  type: inventory.type.default('flower'),
  stock: inventory.stock.default(0),
  minStock: inventory.minStock.default(5),
  active: inventory.active.default(true),
})
export const updateInventorySchema = Joi.object(inventory).min(1)

export const settingsSchema = Joi.object({
  bankName: Joi.string().trim().max(40),
  accountNumber: Joi.string().trim().pattern(/^\d{6,20}$/).allow('', null).messages({ 'string.pattern.base': 'Account number must be 6-20 digits.' }),
  accountName: Joi.string().trim().max(80).allow('', null),
  cutoffHour: Joi.number().integer().min(0).max(23),
  paymentDeadlineHours: Joi.number().integer().min(1).max(72),
  shippingFee: Joi.number().integer().min(0).max(1_000_000),
  whatsappNumber: Joi.string().trim().pattern(/^62\d{8,13}$/).messages({ 'string.pattern.base': 'WhatsApp number must start with 62 (e.g. 62812xxxxxxx).' }),
}).min(1)

export const salesReportSchema = Joi.object({
  granularity: Joi.string().valid('daily', 'monthly').default('daily'),
  from: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
  to: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
})
