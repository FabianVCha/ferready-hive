// Pass this file to Playwright browser_run_code's filename parameter.
async (page) => {
  const slug = "104412-a12-rot-1";
  for (const available of [true, false]) {
    const context = await page.context().browser().newContext();
    const p = await context.newPage();
    try {
      await p.route("**/api/selection-cart", (route) => route.fulfill({ json: {
        mode: "commerce", pricing_status: "medusa", checkout_allowed: false,
        eligible_slugs: [slug], prices: { [slug]: 12_000 },
        items: [{ slug, quantity: 2, unit_price: available ? 10_000 : null, total: available ? 20_000 : null }],
        totals: { currency_code: "cop", subtotal: available ? 20_000 : 0, total: available ? 20_000 : 0, tax_total: 0, shipping_total: 0 },
      } }));
      await p.goto("http://localhost:8000/carrito");
      await p.getByRole("button", { name: "Ir a pagar", exact: true }).waitFor();
      const line = await p.locator(".cart-item").innerText();
      if (!(available ? /10\.000 por unidad/ : /Precio por confirmar/).test(line) || /12\.000 por unidad/.test(line)) {
        throw new Error("Catalog changes must not override a persisted cart-line price: " + line);
      }
      if (!(await p.getByRole("button", { name: "Ir a pagar", exact: true }).isDisabled())) throw new Error("Gateway must remain disabled");
    } finally { await context.close(); }
  }
  return "PASS: persisted line prices and unavailable lines remain authoritative; gateway disabled.";
}
