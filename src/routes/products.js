import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { listProductsSchema } from '../validators/products.js'
import * as c from '../controllers/products.js'

const router = Router()
router.get('/', validate(listProductsSchema, 'query'), c.listProducts)
router.get('/:id', c.getProduct)
export default router
