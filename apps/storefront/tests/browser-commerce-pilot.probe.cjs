const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdir } = require("node:fs/promises");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const approved = require("../../../data/project/first15-truper.json");

const base = new URL(process.env.STOREFRONT_URL || "http://127.0.0.1:3172");
assert.equal(base.hostname, "127.0.0.1", "Run only against a disposable local storefront");
const unitMinor = Number(process.env.PILOT_FIXTURE_UNIT_AMOUNT_MINOR);
assert.ok(Number.isSafeInteger(unitMinor) && unitMinor > 0, "Supply the disposable fixture's unit price in COP hundredths");
const format = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", currencyDisplay: "code",
  minimumFractionDigits: 0, maximumFractionDigits: 2 });
const api = "/api/commerce/pilot-cart";
const product = "/p/104412-a12-rot-1";
const cart = "/carrito";
const draft = approved.products.find(({ reference }) => reference === "104271");
const purchaseName = "Precio y disponibilidad para el carrito";
const confirmedName = "Productos con precio confirmado";
const selectionName = "Pendientes de cotización";

async function verifyPrintedSummary(page, pdfPath) {
  const anchor = page.getByRole("link", { name: "Ver resumen", exact: true });
  await anchor.press("Enter");
  assert.equal(new URL(page.url()).hash, "#resumen-seleccion");
  const summary = page.getByRole("region", { name: "Resumen del carrito", exact: true });
  assert.equal(await summary.evaluate(node => document.activeElement === node), true);
  const ticket = summary.getByRole("article", { name: "Resumen térmico del carrito" });
  assert.equal(await page.locator(".thermal-receipt").count(), 1);
  assert.match(await ticket.innerText(), /Productos con precio confirmado[\s\S]*104412[\s\S]*20 × COP[\s\S]*Subtotal de productos[\s\S]*Pendientes de cotización[\s\S]*Precio por confirmar/);
  assert.equal(await ticket.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await page.evaluate(() => { window.print = () => { window.__summaryPrinted = true; }; });
  await summary.getByRole("button", { name: "Imprimir resumen" }).click();
  assert.equal(await page.evaluate(() => window.__summaryPrinted), true);

  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator("#resumen-seleccion .thermal-receipt").evaluate(
    node => getComputedStyle(node).visibility), "visible");
  await page.pdf({ path: pdfPath, format: "A4" });
  const printed = execFileSync("pdftotext", [pdfPath, "-"], { encoding: "utf8" });
  assert.match(printed, /Resumen del carrito[\s\S]*Documento no fiscal[\s\S]*104412[\s\S]*Subtotal de productos[\s\S]*Pendientes de cotización[\s\S]*Precio por confirmar/);
  assert.doesNotMatch(printed, /Seguir explorando|Verificar precio|Imprimir resumen|Explora tu tienda|Tu carrito/);
  await page.emulateMedia({ media: "screen" });
}

async function verifyRecovery(browser) {
  const page = await browser.newPage();
  const attempted = [];
  let error = "reconfirm";
  await page.route(url => url.pathname === api, route => {
    if (route.request().method() !== "POST") return route.continue();
    attempted.push(route.request().headers()["if-match"]);
    if (error === "reconfirm") return route.fulfill({ status: 409, json: { reconfirm: true } });
    if (error === "unresolved") return route.fulfill({ status: 409, json: { guestCart: "unresolved" } });
    return route.fulfill({ status: 409, json: { recovery: "manual" } });
  });
  await page.goto(new URL(product, base).href);
  const panel = page.getByRole("region", { name: purchaseName });
  await panel.getByText(/unidad validada al consultar/).waitFor();
  await panel.getByRole("button", { name: "Preparar carrito", exact: true }).click();
  await panel.getByText(/La cotización cambió/).waitFor();
  await panel.getByRole("button", { name: "Volver a consultar" }).click();
  const confirm = panel.getByRole("button", { name: "Confirmar precio y preparar carrito" });
  await confirm.waitFor();
  assert.equal(attempted.length, 1);
  error = "unresolved";
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === api && response.request().method() === "POST"),
    confirm.click(),
  ]);
  await panel.getByText(/El guardado aún no se confirma/).waitFor();
  await page.reload();
  await panel.getByText(/El guardado aún no se confirma/).waitFor();
  error = "manual";
  await panel.getByRole("button", { name: "Verificar el mismo intento" }).click();
  await panel.getByText(/Este intento necesita revisión/).waitFor();
  await panel.getByRole("link", { name: "Revisar carrito" }).waitFor();
  assert.equal(await panel.getByRole("button", { name: "Verificar el mismo intento" }).count(), 0);
  assert.equal(attempted.length, 3);
  assert.equal(attempted[1], attempted[2]);
  assert.equal(await panel.getByRole("spinbutton", { name: "Cantidad" }).getAttribute("readonly"), "");
  await page.close();
}

async function verifyStaleResponse(browser) {
  const page = await browser.newPage();
  const attempted = [];
  await page.goto(new URL(product, base).href);
  const panel = page.getByRole("region", { name: purchaseName });
  await panel.getByText(/unidad validada al consultar/).waitFor();
  const original = await (await page.request.get(new URL(`${api}?quantity=1`, base).href)).json();
  const newPrice = unitMinor + 100;
  const replacement = { ...original, revision: "f".repeat(64), quote: {
    ...original.quote, itemsAmountMinor: newPrice,
    items: [{ ...original.quote.items[0], unitAmountMinor: newPrice, lineAmountMinor: newPrice }],
  }};
  await page.route(url => url.pathname === api, route => {
    if (route.request().method() !== "POST") return route.continue();
    attempted.push(route.request().headers()["if-match"]);
    return attempted.length === 1
      ? route.fulfill({ status: 412, json: { ...replacement, reconfirm: true } })
      : route.fulfill({ status: 200, json: { ...replacement, guestCart: "saved" } });
  });
  await panel.getByRole("button", { name: "Preparar carrito", exact: true }).click();
  await panel.getByText(`${format.format((unitMinor + 100) / 100)} por unidad`, { exact: false }).waitFor();
  const confirm = panel.getByRole("button", { name: "Confirmar precio y preparar carrito" });
  await confirm.waitFor();
  assert.equal(attempted.length, 1);
  await confirm.click();
  await panel.getByText("Carrito preparado. Aún no es un pedido.").waitFor();
  assert.deepEqual(attempted, [`"${original.revision}"`, `"${"f".repeat(64)}"`]);
  await page.close();
}

async function verifyRepricing(browser, container) {
  assert.match(container, /^[a-f0-9]{64}$/);
  const page = await browser.newPage();
  const paper = page.getByRole("region", { name: purchaseName });
  await page.goto(new URL(`${product}?cantidad=2`, base).href);
  const start = paper.getByRole("button", { name: "Confirmar precio y preparar carrito" });
  await start.waitFor();
  await start.click();
  await paper.getByText("Carrito preparado. Aún no es un pedido.").waitFor();
  const getCart = async () => (await page.context().cookies()).find(cookie => cookie.name === "ferready-commerce-pilot-cart").value;
  const first = await getCart();
  const quoteAtOldPrice = await (await page.request.get(new URL(`${api}?quantity=2`, base).href)).json();
  const updated = (unitMinor + 100) / 100;
  execFileSync("docker", ["exec", container, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
    "-U", "test", "-d", "commerce_pilot_test", "-c", `UPDATE price SET amount = ${updated},
      raw_amount = jsonb_set(raw_amount, '{value}', to_jsonb('${updated}'::text))
    WHERE currency_code = 'cop' AND price_set_id IN (
      SELECT links.price_set_id FROM product_variant_price_set links
        JOIN product_variant variants ON variants.id = links.variant_id
      WHERE variants.sku = '104412'
    );`], { stdio: "pipe" });
  const post = revision => page.request.post(new URL(`${api}?quantity=2`, base).href, {
    headers: { Origin: base.origin, "If-Match": `"${revision}"` },
  });
  const stale = await post(quoteAtOldPrice.revision);
  assert.equal(stale.status(), 412);
  const replacement = await stale.json();
  assert.equal(replacement.reconfirm, true);
  assert.equal(replacement.quote.items[0].unitAmountMinor, unitMinor + 100);
  assert.equal(await getCart(), first);

  await page.goto(new URL(cart, base).href);
  await page.getByText(/El precio o la disponibilidad cambió/).waitFor();
  const staleTicket = page.getByRole("article", { name: "Resumen térmico del carrito" });
  await staleTicket.getByText("Precio y disponibilidad sin verificar.").waitFor();
  assert.doesNotMatch(await staleTicket.innerText(), /COP|Subtotal de productos/);
  await page.getByRole("link", { name: "Volver a cotizar" }).click();
  assert.equal(await paper.getByRole("spinbutton", { name: "Cantidad" }).inputValue(), "2");
  await paper.getByText(`${format.format(updated)} por unidad`, { exact: false }).waitFor();
  assert.equal(await getCart(), first);
  await start.click();
  await paper.getByText("Carrito preparado. Aún no es un pedido.").waitFor();
  const successor = await getCart();
  assert.notEqual(successor, first);
  assert.equal((await post(replacement.revision)).status(), 200);
  assert.equal(await getCart(), successor);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const dir = ".next/commercial-cart-checks";
  await mkdir(dir, { recursive: true });
  try {
    for (const width of [1440, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 500, reducedMotion: "reduce" });
      assert.deepEqual(await page.context().cookies(), []);
      const navCart = page.getByRole("navigation", { name: "Navegación principal" }).getByRole("link", { name: "Carrito", exact: true });
      const summary = page.getByRole("region", { name: confirmedName });
      const selection = page.getByRole("region", { name: selectionName });
      await page.goto(new URL(`/p/${draft.handle}`, base).href);
      assert.equal(await navCart.getAttribute("href"), cart);
      assert.equal(await page.locator('a[href^="/checkout"]').count(), 0);
      await page.getByRole("button", { name: "Añadir al carrito", exact: true }).click();
      await page.getByRole("link", { name: "Ver carrito (1)", exact: true }).waitFor();
      await navCart.click();
      await page.waitForURL(new URL(cart, base).href);
      await summary.getByText("Todavía no tienes productos con precio confirmado.").waitFor();
      await selection.getByRole("heading", { name: draft.title }).waitFor();
      const pendingTicket = page.getByRole("article", { name: "Resumen térmico del carrito" });
      await pendingTicket.getByText("Sin productos con precio confirmado.").waitFor();
      await pendingTicket.getByText(draft.title, { exact: true }).waitFor();
      assert.doesNotMatch(await pendingTicket.innerText(), /COP|Subtotal de productos/);

      const legacyRequests = [];
      page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/selection-cart") legacyRequests.push(request.url());
      });
      assert.equal((await page.goto(new URL(product, base).href)).status(), 200);
      assert.equal(await navCart.getAttribute("href"), cart);
      const purchase = page.getByRole("region", { name: purchaseName });
      await purchase.getByText(`${format.format(unitMinor / 100)} por unidad`, { exact: false }).waitFor();
      assert.equal(await purchase.getByText(/TEST|Existencias iniciales/).count(), 0);
      const quantity = purchase.getByRole("spinbutton", { name: "Cantidad" });
      const action = purchase.getByRole("button", { name: "Preparar carrito" });

      await quantity.fill("21");
      await purchase.getByText("No hay existencias suficientes para la cantidad solicitada.").waitFor();
      assert.equal(await action.getAttribute("aria-disabled"), "true");
      assert.equal(await purchase.getByText(/COP/).count(), 0);
      await quantity.fill("20");
      await purchase.getByText("20 unidades validadas al consultar.").waitFor();
      assert.equal(await action.getAttribute("aria-disabled"), "false");

      const request = page.context().request;
      const quote = await (await request.get(new URL(`${api}?quantity=1`, base).href)).json();
      const create = new URL(`${api}?quantity=20`, base).href;
      assert.equal((await request.post(create, { headers: { Origin: "https://other.example.test", "If-Match": `"${quote.revision}"` } })).status(), 403);
      assert.equal((await request.post(create, { headers: { Origin: base.origin, "If-Match": `"${quote.revision}"` } })).status(), 412);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, `PDP overflow at ${width}px`);
      await purchase.screenshot({ path: `${dir}/pdp-${width}.png` });

      await action.click();
      await purchase.getByText("Carrito preparado. Aún no es un pedido.").waitFor();
      const ownerCookie = () => page.context().cookies().then(cookies => cookies.find(cookie => cookie.name === "ferready-commerce-pilot-cart"));
      const firstCart = await ownerCookie();
      const current = await (await request.get(create)).json();
      const replay = await request.post(create, { headers: { Origin: base.origin, "If-Match": `"${current.revision}"` } });
      assert.equal(replay.status(), 200);
      const replayed = await replay.text();
      assert.match(replayed, /"guestCart":"saved"/);
      assert.doesNotMatch(replayed, /gc_|cart_id|variant_|sales_channel_id/);
      assert.equal((await ownerCookie()).value, firstCart.value);
      assert.deepEqual(legacyRequests, []);
      await purchase.getByRole("link", { name: "Ver carrito", exact: true }).click();
      await page.waitForURL(new URL(cart, base).href);
      await summary.getByText("Subtotal de productos").waitFor();
      await summary.getByText(/Código 104412/).waitFor();
      await summary.getByText(/20 × COP/).waitFor();
      await selection.getByRole("heading", { name: draft.title }).waitFor();
      await selection.getByText("Precio por confirmar", { exact: true }).waitFor();
      assert.equal(await selection.getByRole("spinbutton").inputValue(), "1");
      assert.doesNotMatch(await selection.innerText(), /COP|Subtotal de productos|104412/);
      assert.ok(await summary.getByText(format.format(unitMinor * 20 / 100), { exact: true }).count() > 0);
      assert.equal(await page.locator('a[href^="/checkout"], a[href="/carrito/comercial"]').count(), 0);
      assert.match(await page.locator("main").innerText(), /No se aceptan pagos, no se reservan existencias y no se crean pedidos/);
      const cookies = await page.context().cookies();
      for (const name of ["ferready-selection", "ferready-commerce-pilot-guest", "ferready-commerce-pilot-cart"]) {
        const cookie = cookies.find(cookie => cookie.name === name);
        assert.ok(cookie?.httpOnly);
      }
      await page.reload();
      await summary.getByText("Subtotal de productos").waitFor();
      await selection.getByRole("heading", { name: draft.title }).waitFor();
      assert.equal(await navCart.getAttribute("aria-current"), "page");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, `Cart overflow at ${width}px`);
      const subtotal = summary.locator(".summary-total strong");
      assert.ok(await subtotal.evaluate(element => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return text.getClientRects().length === 1;
      }));
      assert.ok(await page.getByRole("heading", { name: "Tu carrito", exact: true }).evaluate(
        heading => heading.getBoundingClientRect().top >= document.querySelector(".fr-header").getBoundingClientRect().bottom));
      await page.screenshot({ path: `${dir}/cart-${width}.png`, fullPage: true });
      await verifyPrintedSummary(page, `${dir}/summary-${width}.pdf`);
      console.log(`Shared cart, real stock and identical retry passed at ${width}px.`);
      await page.close();
    }

    const page = await browser.newPage();
    await page.goto(new URL("/carrito/comercial", base).href);
    await page.waitForURL(new URL(cart, base).href);
    await page.getByText("Todavía no tienes productos con precio confirmado.").waitFor();
    await page.getByText("Todavía no tienes productos pendientes de cotización.").waitFor();
    assert.equal(await page.getByRole("link", { name: "Ver resumen", exact: true }).count(), 0);
    assert.equal(await page.locator(".thermal-receipt").count(), 0);
    assert.equal((await page.goto(new URL("/checkout", base).href)).status(), 404);
    assert.equal((await page.goto(new URL("/checkout-test", base).href)).status(), 404);
    const legacyOnly = await page.request.post(new URL(`${api}?quantity=1`, base).href, {
      headers: { Origin: base.origin, Cookie: `ferready-selection=${"c".repeat(64)}`, "If-Match": `"${"a".repeat(64)}"` },
    });
    assert.equal(legacyOnly.status(), 401);
    for (const { handle } of approved.products) {
      const path = `/p/${handle}`;
      if (path === product) continue;
      const response = await page.request.get(new URL(path, base).href);
      assert.equal(response.status(), 200);
      const markup = await response.text();
      assert.doesNotMatch(markup, /aria-label="Precio y disponibilidad para el carrito"|Existencias iniciales de prueba|href="\/checkout-test/);
      assert.match(markup, /Precio por confirmar/);
    }
    await verifyStaleResponse(browser);
    await verifyRecovery(browser);
    if (process.env.PILOT_FIXTURE_DB_CONTAINER) await verifyRepricing(browser, process.env.PILOT_FIXTURE_DB_CONTAINER);
    console.log("Passed unified cart, guest isolation, stock rejection, stale confirmation and recovery UI at 1440/390/320.");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
