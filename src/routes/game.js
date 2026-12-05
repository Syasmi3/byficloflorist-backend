import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { idParam } from '../validators/orders.js'
import { designSchema } from '../validators/app.js'
import * as c from '../controllers/game.js'

const router = Router()
router.get('/items', c.listItems) // publik: item yang stoknya ada
router.use('/designs', requireAuth) // simpan desain wajib login
router.post('/designs', validate(designSchema), c.saveDesign)
router.get('/designs', c.listDesigns)
router.get('/designs/:id', validate(idParam, 'params'), c.getDesign)
router.put('/designs/:id', validate(idParam, 'params'), validate(designSchema), c.updateDesign)
router.delete('/designs/:id', validate(idParam, 'params'), c.deleteDesign)
export default router
