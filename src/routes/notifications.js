import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { idParam } from '../validators/orders.js'
import * as c from '../controllers/notifications.js'

const router = Router()
router.use(requireAuth)
router.get('/', c.list)
router.post('/read-all', c.markAllRead)
router.post('/:id/read', validate(idParam, 'params'), c.markRead)
export default router
