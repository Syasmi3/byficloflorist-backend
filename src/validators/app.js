import Joi from 'joi'

export const designSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).required().messages({ 'string.empty': 'Please name your design.', 'any.required': 'Please name your design.' }),
  items: Joi.array()
    .items(Joi.object({ itemId: Joi.string().guid().required(), qty: Joi.number().integer().min(1).max(50).required() }))
    .min(1).max(40).required().messages({ 'array.min': 'Add at least one item to your bouquet.', 'any.required': 'Add at least one item to your bouquet.' }),
})

export const chatSchema = Joi.object({
  message: Joi.string().trim().min(1).max(500).required().messages({ 'string.empty': 'Please type a message.', 'any.required': 'Please type a message.' }),
  sessionId: Joi.string().trim().max(64).default(() => `s-${Math.random().toString(36).slice(2, 10)}`),
})

export const recommendSchema = Joi.object({
  budget: Joi.number().integer().min(10000).max(100_000_000).required().messages({
    'any.required': 'Please enter your budget.', 'number.base': 'Please enter your budget.', 'number.min': 'Budget must be at least Rp 10.000.',
  }),
  theme: Joi.string().trim().max(60).allow('').default(''),
  occasion: Joi.string().trim().max(60).allow('').default(''),
}).custom((v, helpers) => (!v.theme && !v.occasion ? helpers.error('any.custom') : v))
  .messages({ 'any.custom': 'Please tell us the theme or the occasion.' })

export const updateMeSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).allow('', null),
  phone: Joi.string().trim().pattern(/^(\+62|62|0)8\d{7,12}$/).allow('', null).messages({ 'string.pattern.base': 'Please enter a valid Indonesian mobile number.' }),
}).min(1)
