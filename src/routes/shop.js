import { Router } from 'express'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { addCartSchema, createAddressSchema, quoteSchema, updateAddressSchema, updateCartSchema } from '../validators/app.js'
import { idParam } from '../validators/orders.js'
import * as shop from '../controllers/shop.js'
import * as products from '../controllers/products.js'

const router = Router()

// publik
router.get('/shipping/zones', shop.shippingZones)
router.post('/shipping/quote', validate(quoteSchema), shop.shippingQuote)

// wajib login (hanya untuk path di bawah ini, agar rute publik lain tidak ikut terkunci)
router.use(['/me', '/cart', '/addresses', '/wishlist'], requireAuth)
router.get('/me/dashboard', shop.dashboard)

router.get('/cart', shop.getCart)
router.post('/cart/items', validate(addCartSchema), shop.addToCart)
router.patch('/cart/items/:id', validate(idParam, 'params'), validate(updateCartSchema), shop.updateCartItem)
router.delete('/cart/items/:id', validate(idParam, 'params'), shop.removeCartItem)
router.delete('/cart', shop.clearCart)

router.get('/addresses', shop.listAddresses)
router.post('/addresses', validate(createAddressSchema), shop.createAddress)
router.patch('/addresses/:id', validate(idParam, 'params'), validate(updateAddressSchema), shop.updateAddress)
router.delete('/addresses/:id', validate(idParam, 'params'), shop.deleteAddress)

router.get('/wishlist', products.listWishlist)
router.post('/wishlist/:productId', products.addWishlist)
router.delete('/wishlist/:productId', products.removeWishlist)
export default router
