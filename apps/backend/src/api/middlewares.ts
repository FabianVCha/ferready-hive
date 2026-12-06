import { configureStoreSearch, defineMiddlewares } from '@medusajs/framework/http'
import { nativeCartMatcher, nativeCartRelatedMatcher, protectNativeCommerceCart } from './store/commerce/native-cart-access'

// The product index declares filterable `status` and `sales_channel_ids`, so
// the route narrows it to published products in the key's sales channels.
export default defineMiddlewares({
  routes: [
    { matcher: nativeCartMatcher, middlewares: [protectNativeCommerceCart] },
    { matcher: nativeCartRelatedMatcher, middlewares: [protectNativeCommerceCart] },
    { method: ['POST'], matcher: '/webhooks/orders/v1', bodyParser: false },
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
