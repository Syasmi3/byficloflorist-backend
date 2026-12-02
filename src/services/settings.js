import { query } from '../db/pool.js'

export const getSettings = async (db = { query }) => (await db.query('SELECT * FROM store_settings WHERE id = 1')).rows[0]

export const toSettings = (s) => ({
  bankName: s.bank_name,
  accountNumber: s.bca_account_number,
  accountName: s.bca_account_name,
  cutoffHour: s.cutoff_hour,
  paymentDeadlineHours: s.payment_deadline_hours,
  shippingFee: s.shipping_fee,
  whatsappNumber: s.whatsapp_number,
})
