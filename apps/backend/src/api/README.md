# Custom API Routes

An API Route is a REST API endpoint.

An API Route is created in a TypeScript or JavaScript file under the `/src/api` directory of your Medusa application. The file’s name must be `route.ts` or `route.js`.

> Learn more about API Routes in [this documentation](https://docs.medusajs.com/learn/fundamentals/api-routes)

## Commercial quote

`POST /store/commerce/quote` checks approved merchandise prices and sellable
stock in the channel of the `x-publishable-api-key`. Send a Colombian COP
region and 1–20 distinct variants or approved references:

```json
{"region_id":"reg_EXAMPLE","items":[{"reference":"104412","quantity":2}]}
```

Use `variant_id` or `reference` for the entire request, with whole quantities
from 1 to 100. A successful response includes the region, sales channel,
currency, and merchandise total; each line includes variant, quantity, unit
and line amounts and tax inclusion. Reference requests also return
`reference`. Amounts are in hundredths of COP.

Unavailable references, prices, or stock return `409`. Responses are not
cached. A quote does not reserve stock, create a cart, charge payment, or
accept an order.

## Commercial guest cart

`POST /store/commerce/carts` accepts the reference-mode quote request. Pass the
same channel-scoped publishable key, a server-side `x-commerce-guest-token`
(32 random bytes encoded as 64 lowercase hex characters), and a stable
`Idempotency-Key` (8–128 ASCII letters, digits, underscores, or hyphens).
A successful response contains the quote and an opaque `cart_id`.

An optional `expected_quote` contains `items_amount_minor` and `items` with
`reference`, `quantity`, `unit_amount_minor`, and `is_tax_inclusive`. Use the
server quote values in COP hundredths. A mismatch returns `409 quote_changed`.
Reconfirm a new quote before using a new key; retries for one confirmation
must reuse its key and unchanged input.

`GET /store/commerce/carts/{cart_id}` requires the same token and channel.
It revalidates the cart, and returns `404` for another guest.
`cart_unresolved` means no completed native write could be verified. Retry the
same key, not a new one. `cart_reconciliation_required` requires operator
review of the access record and native cart evidence. A cart does not reserve
inventory, start checkout, or accept payment.

### Disposable quote and cart verification

With backend dependencies installed and `postgres:16-alpine` available
locally, run `bash scripts/run-order-intake-tests.sh --commerce-quote`.
This runs HTTP checks against a fresh loopback-only database and stops it on
exit. It does not use the configured deployment database.

### Disposable Bogotá pilot

From the repository root with backend dependencies installed:

```bash
env -i HOME="$HOME" PATH="$PATH" TMPDIR=/tmp/opencode \
  bash scripts/run-order-intake-tests.sh --commerce-pilot
```

The runner publishes only the test copy of `104412`, with 20 units in the
Bogotá test channel, and leaves the other 13 references as selection-only
drafts. It starts without carts or selections. The printed
`COMMERCE_PILOT_CONFIG` file contains the fixture details and `frontendEnv`
for the disposable storefront. Database and signing credentials stay in
the harness.

Once the storefront pilot slice is present, run this from `apps/storefront`
with the printed configuration path:

```bash
env -i HOME="$HOME" PATH="$PATH" NEXT_TELEMETRY_DISABLED=1 \
  STOREFRONT_ORIGIN=http://127.0.0.1:8000 \
  node - /tmp/opencode/commerce-pilot.XXXXXXXX/commerce-pilot.json <<'NODE'
const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { frontendEnv } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const result = spawnSync("npm", ["run", "dev", "--", "--hostname", "127.0.0.1"], {
  env: { ...process.env, ...frontendEnv },
  stdio: "inherit",
});
process.exitCode = result.status ?? 1;
NODE
```

Open `http://127.0.0.1:8000/p/104412-a12-rot-1` in a fresh browser context.
Use `--commerce-pilot-check` instead to run the backend HTTP and restart
checks and stop the database automatically.

## Creating routes

For example, to create a `GET` API Route at `/store/hello-world`, create the file `src/api/store/hello-world/route.ts` with the following content:

```ts
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.json({
    message: "Hello world!",
  });
}
```

## Supported HTTP methods

The file based routing supports the following HTTP methods:

- GET
- POST
- PUT
- PATCH
- DELETE
- OPTIONS
- HEAD

You can define a handler for each of these methods by exporting a function with the name of the method in the paths `route.ts` file.

For example:

```ts
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  // Handle GET requests
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Handle POST requests
}

export async function PUT(req: MedusaRequest, res: MedusaResponse) {
  // Handle PUT requests
}
```

## Parameters

To create an API route that accepts a path parameter, create a directory within the route's path whose name is of the format `[param]`.

For example, if you want to define a route that takes a `productId` parameter, you can do so by creating a file called `/api/products/[productId]/route.ts`:

```ts
import type {
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const { productId } = req.params;

  res.json({
    message: `You're looking for product ${productId}`
  })
}
```

To create an API route that accepts multiple path parameters, create within the file's path multiple directories whose names are of the format `[param]`.

For example, if you want to define a route that takes both a `productId` and a `variantId` parameter, you can do so by creating a file called `/api/products/[productId]/variants/[variantId]/route.ts`.

## Using the container

The Medusa container is available on `req.scope`. Use it to access modules' main services and other registered resources:

```ts
import type {
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

export const GET = async (
  req: MedusaRequest,
  res: MedusaResponse
) => {
  const productModuleService = req.scope.resolve("product")

  const [, count] = await productModuleService.listAndCount()

  res.json({
    count,
  })
}
```

## Middleware

You can apply middleware to your routes by creating a file called `/api/middlewares.ts`. This file must export a configuration object with what middleware you want to apply to which routes.

For example, if you want to apply a custom middleware function to the `/store/custom` route, you can do so by adding the following to your `/api/middlewares.ts` file:

```ts
import { defineMiddlewares } from "@medusajs/framework/http"
import type {
  MedusaRequest,
  MedusaResponse,
  MedusaNextFunction,
} from "@medusajs/framework/http";

async function logger(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  console.log("Request received");
  next();
}

export default defineMiddlewares({
  routes: [
    {
      matcher: "/store/custom",
      middlewares: [logger],
    },
  ],
})
```

The `matcher` property can be either a string or a regular expression. The `middlewares` property accepts an array of middleware functions.
