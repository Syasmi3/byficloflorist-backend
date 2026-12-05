import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { singleFile } from '../middleware/upload.js'
import { idParam, intIdParam, listOrdersSchema, rejectSchema, shipSchema } from '../validators/orders.js'
import {
  addOnSchema, adjustStockSchema, createInventorySchema, createProductSchema, listAdminProductsSchema, listInventorySchema, reportSchema,
  settingsSchema, templateSchema, updateAddOnSchema, updateInventorySchema, updateProductSchema, updateZoneSchema, zoneSchema,
} from '../validators/admin.js'
import * as orders from '../controllers/adminOrders.js'
import * as catalog from '../controllers/adminCatalog.js'
import * as settings from '../controllers/adminSettings.js'
import * as reports from '../controllers/adminReports.js'

const router = Router()
router.use(requireAuth, requireRole('admin'))
const id = validate(idParam, 'params')
const intId = validate(intIdParam, 'params')
const IMG = ['image/jpeg', 'image/png', 'image/webp']
const MB4 = 4 * 1024 * 1024

router.get('/overview', reports.overview)
router.get('/reports/sales', validate(reportSchema, 'query'), reports.salesReport)

router.get('/orders', validate(listOrdersSchema, 'query'), orders.listOrders)
router.get('/orders/:id', id, orders.getOrder)
router.post('/orders/:id/verify', id, orders.verify)
router.post('/orders/:id/reject', id, validate(rejectSchema), orders.reject)
router.post('/orders/:id/ship', id, validate(shipSchema), orders.ship)
router.post('/orders/:id/complete', id, orders.complete)
router.post('/orders/:id/cancel', id, orders.cancel)

router.get('/products', validate(listAdminProductsSchema, 'query'), catalog.listProducts)
router.post('/products', validate(createProductSchema), catalog.createProduct)
router.get('/products/:id', catalog.getProduct)
router.patch('/products/:id', validate(updateProductSchema), catalog.updateProduct)
router.delete('/products/:id', catalog.deleteProduct)
router.post('/products/:id/images', singleFile('image', IMG, MB4, 'foto'), catalog.addProductImage)
router.delete('/products/:id/images/:index', catalog.removeProductImage)

router.get('/inventory', validate(listInventorySchema, 'query'), catalog.listInventory)
router.post('/inventory', validate(createInventorySchema), catalog.createInventory)
router.patch('/inventory/:id', id, validate(updateInventorySchema), catalog.updateInventory)
router.post('/inventory/:id/adjust', id, validate(adjustStockSchema), catalog.adjustInventory)
router.delete('/inventory/:id', id, catalog.deleteInventory)
router.post('/inventory/:id/image', id, singleFile('image', ['image/png', 'image/webp'], MB4, 'gambar PNG'), catalog.uploadInventoryImage)

router.get('/add-ons', catalog.listAddOns)
router.post('/add-ons', validate(addOnSchema), catalog.createAddOn)
router.patch('/add-ons/:id', intId, validate(updateAddOnSchema), catalog.updateAddOn)
router.delete('/add-ons/:id', intId, catalog.deleteAddOn)

router.get('/settings', settings.getSettingsHandler)
router.put('/settings', validate(settingsSchema), settings.updateSettings)
router.get('/shipping-zones', settings.listZones)
router.post('/shipping-zones', validate(zoneSchema), settings.createZone)
router.patch('/shipping-zones/:id', intId, validate(updateZoneSchema), settings.updateZone)
router.delete('/shipping-zones/:id', intId, settings.deleteZone)
router.get('/email-templates', settings.listTemplates)
router.put('/email-templates/:key', validate(templateSchema), settings.updateTemplate)
export default router
