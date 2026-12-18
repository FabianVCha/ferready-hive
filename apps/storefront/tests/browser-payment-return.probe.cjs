// Run against an isolated storefront with a successful synthetic cart fixture only.
const assert = require("node:assert/strict");

async function checkReturns(origin) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
  const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER_EXE, args: [
    "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--proxy-server=http://127.0.0.1:1",
  ] });
  try {
    for (const [route, status, title] of [
      ["exito", "rejected", "Volviste de Mercado Pago"],
      ["error", "approved", "Pago sin confirmar"],
      ["pendiente", "approved", "Verifica el estado del pago"],
    ]) {
      const context = await browser.newContext({ serviceWorkers: "block" });
      try {
        const apiCalls = [];
        await context.route("**/*", route => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname.startsWith("/api/")) apiCalls.push(`${request.method()} ${url.pathname}`);
          if (request.method() !== "GET") return route.abort();
          return route.continue();
        });
        const page = await context.newPage();
        const paymentId = `synthetic-return-${route}-417`;
        const response = await page.goto(`${origin}/pago/${route}?status=${status}&payment_id=${paymentId}`, { waitUntil: "networkidle" });
        assert.equal(response.status(), 200);
        const section = page.getByRole("region", { name: title, exact: true });
        const backToCart = section.getByRole("link", { name: "Volver al carrito" });
        assert.equal(await backToCart.getAttribute("href"), "/carrito");
        assert.ok(!(await page.content()).includes(paymentId));
        assert.deepEqual(apiCalls, []);
        assert.ok(!(await context.cookies()).some(({ name }) => name === "ferready-selection"));

        const loadCart = page.waitForResponse(response => response.url() === `${origin}/api/selection-cart` && response.ok());
        await backToCart.click();
        await loadCart;
        await page.waitForURL(`${origin}/carrito`);
        assert.ok((await context.cookies()).some(({ name }) => name === "ferready-selection"));
      } finally {
        await context.close();
      }
    }
    console.log("3/3 returns left the cart untouched; all 3 cart links loaded a selection.");
  } finally {
    await browser.close();
  }
}

module.exports = checkReturns;
if (require.main === module) checkReturns(process.env.RETURN_PROBE_ORIGIN).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
