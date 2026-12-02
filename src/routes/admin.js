import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { singleFile } from '../middleware/upload.js'
import { idParam, listOrdersSchema, rejectSchema, statusSchema } from '../validators/orders.js'
import { createInventorySchema, createProductSchema, salesReportSchema, settingsSchema, updateInventorySchema, updateProductSchema } from '../validators/admin.js'
import * as c from '../controllers/admin.js'

const router = Router()
router.use(requireAuth, requireRole('admin'))
const id = validate(idParam, 'params')

router.get('/overview', c.overview)

router.get('/orders', validate(listOrdersSchema, 'query'), c.listOrders)
router.get('/orders/:id', id, c.getOrder)
router.post('/orders/:id/verify', id, c.verify)
router.post('/orders/:id/reject', id, validate(rejectSchema), c.reject)
router.post('/orders/:id/status', id, validate(statusSchema), c.setStatus)
router.post('/orders/:id/cancel', id, c.cancel)

router.get('/products', c.listProducts)
router.post('/products', validate(createProductSchema), c.createProduct)
router.patch('/products/:id', validate(updateProductSchema), c.updateProduct)
router.delete('/products/:id', c.deleteProduct)
router.post('/products/:id/image', singleFile('image', ['image/jpeg', 'image/png', 'image/webp'], 2 * 1024 * 1024, 'image'), c.uploadProductImage)

router.get('/inventory', c.listInventory)
router.post('/inventory', validate(createInventorySchema), c.createInventory)
router.patch('/inventory/:id', id, validate(updateInventorySchema), c.updateInventory)
router.delete('/inventory/:id', id, c.deleteInventory)

router.get('/settings', c.getSettingsHandler)
router.put('/settings', validate(settingsSchema), c.updateSettings)

router.get('/reports/sales', validate(salesReportSchema, 'query'), c.salesReport)
export default router
