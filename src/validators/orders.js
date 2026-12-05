import Joi from 'joi'

const ymd = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/)
const phone = Joi.string().trim().pattern(/^(\+62|62|0)8\d{7,12}$/)

const orderBase = {
  items: Joi.array()
    .items(Joi.object({
      productId: Joi.string().trim().max(60).required(),
      variantKey: Joi.string().trim().lowercase().max(20).allow('', null).default(null),
      color: Joi.string().trim().max(30).allow('', null).default(''),
      qty: Joi.number().integer().min(1).max(20).default(1),
    }))
    .max(30).default([]),
  fromCart: Joi.boolean().default(false),
  designId: Joi.string().guid().allow(null, '').default(null),
  addOns: Joi.array().items(Joi.object({ id: Joi.number().integer().required(), qty: Joi.number().integer().min(1).max(5).default(1) })).max(10).default([]),
  deliveryMethod: Joi.string().valid('delivery', 'pickup').default('delivery'),
  addressId: Joi.string().guid().allow(null, ''),
  recipientName: Joi.string().trim().min(2).max(80),
  recipientPhone: phone.messages({ 'string.pattern.base': 'Nomor WhatsApp tidak valid (contoh: 0812xxxxxxx).' }),
  address: Joi.string().trim().min(5).max(300).allow(''),
  districtCity: Joi.string().trim().max(120).allow(''),
  postalCode: Joi.string().trim().pattern(/^\d{5}$/).allow('').messages({ 'string.pattern.base': 'Kode pos harus 5 digit.' }),
  landmark: Joi.string().trim().max(120).allow(''),
  zoneId: Joi.number().integer(),
  quoteToken: Joi.string().max(600).allow('', null),
}

const required = (label) => ({ 'string.empty': `${label} wajib diisi.`, 'any.required': `${label} wajib diisi.`, 'string.min': `${label} terlalu pendek.` })

// Bila pakai alamat tersimpan (addressId), isian manual tidak diperlukan.
const manualOnly = (schema) => Joi.when('addressId', { is: Joi.string().guid().required(), then: Joi.any(), otherwise: schema })
const deliveryOnly = (schema, fallback) =>
  manualOnly(Joi.when('deliveryMethod', { is: 'pickup', then: fallback, otherwise: schema }))

export const createOrderSchema = Joi.object({
  ...orderBase,
  recipientName: manualOnly(orderBase.recipientName.required().messages(required('Nama penerima'))),
  recipientPhone: manualOnly(orderBase.recipientPhone.required().messages({ ...required('Nomor WhatsApp penerima'), 'string.pattern.base': 'Nomor WhatsApp tidak valid (contoh: 0812xxxxxxx).' })),
  address: deliveryOnly(Joi.string().trim().min(5).max(300).required().messages(required('Alamat lengkap')), Joi.string().trim().max(300).allow('').default('')),
  districtCity: deliveryOnly(
    Joi.when('zoneId', { is: Joi.exist(), then: Joi.string().trim().max(120).allow('').default(''), otherwise: Joi.string().trim().min(2).max(120).required().messages(required('Kecamatan / kota')) }),
    Joi.string().trim().max(120).allow('').default('')),
  deliveryDate: ymd.required().messages({ 'any.required': 'Tanggal kirim wajib diisi.', 'string.pattern.base': 'Tanggal kirim harus berformat YYYY-MM-DD.' }),
  deliverySlot: Joi.string().trim().max(30).allow('', null),
  cardMessage: Joi.string().trim().max(250).allow('').default(''),
  note: Joi.string().trim().max(300).allow('').default(''),
  saveAddress: Joi.boolean().default(false),
  addressLabel: Joi.string().trim().max(30).allow(''),
})

export const previewOrderSchema = Joi.object({
  ...orderBase,
  recipientName: orderBase.recipientName.allow(''),
  recipientPhone: Joi.string().allow(''),
})

export const proofFieldsSchema = Joi.object({
  senderName: Joi.string().trim().min(2).max(80).required().messages(required('senderName', 'Nama pengirim')),
  transferDate: ymd.required().messages({ 'any.required': 'Tanggal transfer wajib diisi.', 'string.pattern.base': 'Tanggal transfer harus berformat YYYY-MM-DD.' }),
})

export const rejectSchema = Joi.object({
  reasonCode: Joi.string().valid('amount_mismatch', 'unreadable', 'wrong_account', 'invalid', 'other').required()
    .messages({ 'any.required': 'Pilih alasan penolakan.', 'any.only': 'Alasan penolakan tidak valid.' }),
  note: Joi.string().trim().min(3).max(300).required().messages(required('note', 'Catatan untuk pelanggan')),
})

export const shipSchema = Joi.object({ courierNote: Joi.string().trim().max(200).allow('').default('') })

export const listOrdersSchema = Joi.object({
  status: Joi.string().trim().max(200).allow(''),
  q: Joi.string().trim().max(80).allow(''),
  from: ymd, to: ymd,
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(15),
})

export const idParam = Joi.object({ id: Joi.string().guid().required() })
export const intIdParam = Joi.object({ id: Joi.number().integer().required() })
