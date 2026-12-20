import { configureStoreSearch, defineMiddlewares, errorHandler } from '@medusajs/framework/http'
import { nativeCartMatcher, nativeCartRelatedMatcher, protectNativeCommerceCart } from './store/commerce/native-cart-access'

const defaultErrorHandler = errorHandler()

// The product index declares filterable `status` and `sales_channel_ids`, so
// the route narrows it to published products in the key's sales channels.
export default defineMiddlewares({
  errorHandler: (error, req, res, next) => {
    if (req.method === 'POST' && /^\/checkout\/start\/?$/i.test(req.path) &&
        (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large')) {
      // JSON syntax errors can include the buyer's contact text in their message.
      res.setHeader('Cache-Control', 'no-store')
      res.status(error.type === 'entity.too.large' ? 413 : 400).json({ message: 'Invalid checkout contact' })
      return
    }
    return defaultErrorHandler(error, req, res, next)
  },
  routes: [
    { method: ['POST'], matcher: '/checkout/start', bodyParser: { sizeLimit: 4096 } },
    { matcher: nativeCartMatcher, middlewares: [protectNativeCommerceCart] },
    { matcher: nativeCartRelatedMatcher, middlewares: [protectNativeCommerceCart] },
    { method: ['POST'], matcher: '/webhooks/orders/v1', bodyParser: false },
    { method: ['POST'], matcher: '/webhooks/mercadopago', bodyParser: false },
    { method: ['PATCH'], matcher: '/admin/received-orders/:id', bodyParser: false },
    {
      method: ['POST'],
      matcher: '/store/search',
      middlewares: [
        configureStoreSearch({
          allowed_indexes: {
            product: true,
          },
        }),
      ],
    },
  ],
})
