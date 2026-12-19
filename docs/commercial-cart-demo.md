# Commercial cart demo for product review

Show one cart with priced products and items awaiting a quote. This demo
uses disposable Medusa and PostgreSQL data on the presenter's computer.
It does not change production, reserve stock, collect payment, or create orders.

## Start the demo

Use a clean demo checkout without local `.env` files. Install both apps'
dependencies first (`npm ci` in `apps/backend` and `apps/storefront`) and have
Docker with the `postgres:16-alpine` image available locally.

```bash
bash scripts/run-commercial-cart-demo.sh
```

Open the product URL printed by the launcher in a fresh browser profile or
private window. The default origin is `http://127.0.0.1:3172`. Present via
screen share; do not expose the demo to the Internet. Stop with **Ctrl+C**
to remove the disposable database.

## Suggested walkthrough

1. Open the Truper drill (`104412`). Show the backend-validated COP 270,000
   unit price. Try 21 units to show the stock warning, then add two units.
2. Open a different reference from the catalog and save one unit for a quote.
3. Use the same **Carrito** link from either product. Show the drill subtotal
   of COP 540,000 and the unpriced reference under **Pendientes de cotización**.
   It must not contribute to the subtotal. There is no payment or order action.
4. Reload the cart and confirm it still belongs to this browser. An unrelated
   private browser profile must not see the first cart.

The price and availability in this walkthrough are fixtures, not a statement
about current live catalog data.

## Private VPS validation

The production deployment workflow publishes `main` to the public store. Do
not use it to seed demo data or start the preview.

An authorized VPS operator can run the same launcher from a separate, reviewed
checkout with its dependencies installed. Keep the production checkout and
environment files untouched. The launcher binds to loopback and creates its
own database. From the presenter’s computer, forward the preview port:

```bash
ssh -N -L 3172:127.0.0.1:3172 user@vps-host
```

Open the same `http://127.0.0.1:3172` URL while the tunnel is active. Do not
add a public tunnel route for the preview. Stop the launcher after the review.
