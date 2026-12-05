import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { optionalAuth, requireAuth } from '../middleware/auth.js'
import { createReviewSchema, listProductsSchema, reviewListSchema } from '../validators/products.js'
import * as c from '../controllers/products.js'

const router = Router()
router.get('/', validate(listProductsSchema, 'query'), c.listProducts)
router.get('/categories', c.listCategories)
router.get('/:id', optionalAuth, c.getProduct)
router.get('/:id/reviews', optionalAuth, validate(reviewListSchema, 'query'), c.listReviews)
router.post('/:id/reviews', requireAuth, validate(createReviewSchema), c.createReview)
export default router
