import Joi from 'joi'

// "roses,lilies" -> ['roses','lilies']
const csv = Joi.string()
  .allow('')
  .custom((value) => value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
  .default([])

export const listProductsSchema = Joi.object({
  search: Joi.string().trim().max(100).allow('').default(''),
  category: csv, // boleh banyak ("hand-bouquet,bloom-box"); "all" = semua
  flowerType: csv,
  occasion: csv,
  color: csv,
  recipient: csv,
  size: csv, // kunci ukuran: s,m,l
  availability: csv, // "in-stock" untuk "Hanya yang tersedia"
  minPrice: Joi.number().integer().min(0),
  maxPrice: Joi.number().integer().min(0),
  sort: Joi.string().valid('default', 'newest', 'popular', 'rating', 'price-asc', 'price-desc', 'name-asc').default('default'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(12),
})

export const reviewListSchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(20).default(5),
})

export const createReviewSchema = Joi.object({
  rating: Joi.number().integer().min(1).max(5).required().messages({ 'any.required': 'Pilih rating 1–5.', 'number.base': 'Pilih rating 1–5.' }),
  comment: Joi.string().trim().max(600).allow('').default(''),
})
