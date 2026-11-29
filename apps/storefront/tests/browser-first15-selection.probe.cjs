const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { products } = require("../../../data/project/first15-truper.json");

const origin = process.env.CATALOG_TEST_ORIGIN || "http://localhost:18580";
const phase = process.argv[2];
assert(["before", "after", "degraded"].includes(phase), "Expected before, after or degraded");
assert(["localhost", "127.0.0.1"].includes(new URL(origin).hostname), "Use an isolated local storefront");
const product = products[0];
const amount = /350[.,\u00a0 ]?000/;

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const initial = page.waitForResponse((response) => response.url() === `${origin}/api/selection-cart`);
      await page.goto(`${origin}/p/${product.handle}`);
      const response = await initial;
      const add = page.getByRole("button", { name: "Añadir al carrito", exact: true });
      if (phase === "after") {
        assert(response.ok());
        const state = await response.json();
        assert.deepEqual(state.eligible_slugs, products.map(({ handle }) => handle).sort());
        assert.equal(state.checkout_allowed, false);
        assert.doesNotMatch(JSON.stringify(state), amount);
        await add.click();
        await page.getByRole("link", { name: "Carrito, 1 productos", exact: true }).click();
        const quantity = page.getByRole("spinbutton", { name: `Cantidad de ${product.title}` });
        await quantity.fill("3");
        await quantity.press("Enter");
        await page.getByRole("link", { name: "Carrito, 3 productos", exact: true }).waitFor();
        await page.reload();
        await page.getByRole("link", { name: "Carrito, 3 productos", exact: true }).waitFor();
        assert.equal(await quantity.inputValue(), "3");
        const cart = await (await context.request.get(`${origin}/api/selection-cart`)).json();
        assert.deepEqual(cart.items, [{ slug: product.handle, quantity: 3 }]);
        assert.equal(cart.checkout_allowed, false);
        assert.doesNotMatch(JSON.stringify(cart), amount);
        assert(await page.getByRole("button", { name: "Compra aún no disponible" }).isDisabled());
        const visitor = await browser.newContext();
        assert.deepEqual(await (await visitor.request.get(`${origin}/api/selection-cart`)).json().then(({ items }) => items), []);
        await visitor.close();
        await page.getByRole("button", { name: "Eliminar", exact: true }).click();
        await page.getByRole("heading", { name: "Tu carrito empieza aquí." }).waitFor();
        await page.reload();
        await page.getByRole("heading", { name: "Tu carrito empieza aquí." }).waitFor();
        assert.equal((await context.request.get(`${origin}/checkout`)).status(), 404);
      } else {
        assert.equal(response.status(), phase === "degraded" ? 503 : 200);
        if (phase === "before") assert.deepEqual((await response.json()).eligible_slugs, []);
        await page.getByText("Ficha informativa. Selección para cotización pendiente de habilitar.").waitFor();
        assert.equal(await add.count(), 0);
        const direct = await context.request.post(`${origin}/api/selection-cart`, {
          headers: { origin },
          data: { slug: product.handle, quantity: 1 },
        });
        assert.equal(direct.status(), phase === "degraded" ? 503 : 404);
      }
      assert.doesNotMatch(await page.locator("main").innerText(), amount);
      assert.deepEqual(errors, []);
      await context.close();
      console.log(`PASS ${phase} at ${width}px`);
    }
  } finally {
    await browser.close();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
