import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { MAX_PROOF_BYTES, singleFile } from '../middleware/upload.js'
import { createOrderSchema, idParam, listOrdersSchema, previewOrderSchema, proofFieldsSchema } from '../validators/orders.js'
import * as c from '../controllers/orders.js'
import { checkoutInfo } from '../controllers/shop.js'

const router = Router()
router.get('/checkout-info', checkoutInfo) // publik: cut-off, jam kirim, zona, tambahan
router.use(requireAuth)
router.post('/preview', validate(previewOrderSchema), c.preview)
router.post('/', validate(createOrderSchema), c.create)
router.get('/', validate(listOrdersSchema, 'query'), c.listMine)
router.get('/lookup/:number', c.lookupByNumber)
router.get('/:id', validate(idParam, 'params'), c.getOne)
router.post('/:id/payment-proof', validate(idParam, 'params'),
  singleFile('proof', ['image/jpeg', 'image/png', 'application/pdf'], MAX_PROOF_BYTES, 'bukti transfer'),
  validate(proofFieldsSchema), c.uploadProof)
router.get('/:id/payment-proof', validate(idParam, 'params'), c.getProof)
router.post('/:id/cancel', validate(idParam, 'params'), c.cancel)
router.get('/:id/receipt', validate(idParam, 'params'), c.receiptPdf)
router.get('/:id/receipt/data', validate(idParam, 'params'), c.receiptJson)
router.post('/:id/receipt/email', validate(idParam, 'params'), c.emailReceipt)
export default router
