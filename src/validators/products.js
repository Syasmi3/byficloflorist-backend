import Joi from 'joi'

// "roses,lilies" -> ['roses','lilies']
const csv = Joi.string()
  .allow('')
  .custom((value) =>
    value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  )
  .default([])

export const listProductsSchema = Joi.object({
  search: Joi.string().trim().max(100).allow('').default(''),
  category: Joi.string().trim().lowercase().max(50).default('all'),
  flowerType: csv,
  occasion: csv,
  color: csv,
  recipient: csv,
  availability: csv,
  sort: Joi.string().valid('default', 'price-asc', 'price-desc', 'name-asc').default('default'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(12),
})
