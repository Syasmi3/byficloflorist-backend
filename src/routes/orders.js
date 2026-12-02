import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { MAX_PROOF_BYTES, singleFile } from '../middleware/upload.js'
import { createOrderSchema, idParam } from '../validators/orders.js'
import * as c from '../controllers/orders.js'

const router = Router()
router.get('/checkout-info', c.checkoutInfo) // publik: jam cut-off, ongkir, rekening
router.use(requireAuth)
router.post('/', validate(createOrderSchema), c.create)
router.get('/', c.listMine)
router.get('/lookup/:number', c.lookupByNumber)
router.get('/:id', validate(idParam, 'params'), c.getOne)
router.post('/:id/payment-proof', validate(idParam, 'params'), singleFile('proof', ['image/jpeg', 'image/png', 'application/pdf'], MAX_PROOF_BYTES, 'payment proof'), c.uploadProof)
router.get('/:id/payment-proof', validate(idParam, 'params'), c.getProof)
router.post('/:id/cancel', validate(idParam, 'params'), c.cancel)
router.get('/:id/receipt', validate(idParam, 'params'), c.receipt)
router.post('/:id/receipt/email', validate(idParam, 'params'), c.emailReceipt)
export default router
