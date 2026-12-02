import Joi from 'joi'

const ymd = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/)

export const createOrderSchema = Joi.object({
  items: Joi.array()
    .items(Joi.object({
      productId: Joi.string().trim().max(60).required(),
      qty: Joi.number().integer().min(1).max(20).default(1),
    }))
    .max(30)
    .default([]),
  designId: Joi.string().guid().allow(null, '').default(null),
  deliveryMethod: Joi.string().valid('delivery', 'pickup').default('delivery'),
  recipientName: Joi.string().trim().min(2).max(80).required().messages({
    'string.empty': 'Recipient name is required.', 'any.required': 'Recipient name is required.', 'string.min': 'Recipient name is too short.',
  }),
  recipientPhone: Joi.string().trim().pattern(/^(\+62|62|0)8\d{7,12}$/).required().messages({
    'string.empty': 'Phone number is required.', 'any.required': 'Phone number is required.',
    'string.pattern.base': 'Please enter a valid Indonesian mobile number (e.g. 0812xxxxxxx).',
  }),
  address: Joi.when('deliveryMethod', {
    is: 'delivery',
    then: Joi.string().trim().min(10).max(300).required().messages({
      'string.empty': 'Delivery address is required.', 'any.required': 'Delivery address is required.', 'string.min': 'Please enter a complete address.',
    }),
    otherwise: Joi.string().trim().max(300).allow('').default(''),
  }),
  deliveryDate: ymd.required().messages({ 'any.required': 'Delivery date is required.', 'string.pattern.base': 'Delivery date must be YYYY-MM-DD.' }),
  note: Joi.string().trim().max(300).allow('').default(''),
})

export const rejectSchema = Joi.object({
  reason: Joi.string().trim().min(3).max(200).required().messages({
    'string.empty': 'Please give a reason.', 'any.required': 'Please give a reason.', 'string.min': 'Please give a reason.',
  }),
})

export const statusSchema = Joi.object({ status: Joi.string().valid('ready', 'completed').required() })

export const listOrdersSchema = Joi.object({
  status: Joi.string().valid('pending_payment', 'awaiting_verification', 'payment_rejected', 'processing', 'ready', 'completed', 'expired', 'cancelled'),
  q: Joi.string().trim().max(80).allow(''),
  from: ymd,
  to: ymd,
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(15),
})

export const idParam = Joi.object({ id: Joi.string().guid().required() })
