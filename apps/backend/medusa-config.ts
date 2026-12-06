import { loadEnv, defineConfig } from '@medusajs/framework/utils'
import { assertSandboxDatabase } from './src/modules/checkout-test/config'

loadEnv(process.env.NODE_ENV || 'development', process.cwd())

// Modest pool: every shared module borrows a connection, and the default of 10
// is exhausted during migrations. Postgres accepts 100, so 20 leaves room for a
// second process while keeping a single app from monopolising the server.
const poolMax = Number(process.env.DB_POOL_MAX ?? 20)
const checkoutTestEnabled = process.env.CHECKOUT_TEST_ENABLED === '1'
if (checkoutTestEnabled) assertSandboxDatabase()

module.exports = defineConfig({
  modules: [
    { resolve: "./src/modules/selection-cart" },
    { resolve: "./src/modules/order-intake" },
    { resolve: "./src/modules/commerce-cart" },
    ...(checkoutTestEnabled ? [
      { resolve: "./src/modules/checkout-test" },
      { resolve: "@medusajs/medusa/payment", options: { providers: [
        { resolve: "./src/modules/mercadopago", id: "checkout-test", options: {} },
      ] } },
    ] : []),
  ],
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    databaseDriverOptions: {
      pool: { min: 2, max: Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 20 }
    },
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: process.env.JWT_SECRET,
      cookieSecret: process.env.COOKIE_SECRET,
    }
  }
})
