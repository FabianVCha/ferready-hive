const assert = require("node:assert/strict");
const { mkdirSync } = require("node:fs");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const origin = process.env.STOREFRONT_URL || "http://127.0.0.1:18860";
const out = process.env.BROWSER_EVIDENCE_DIR || "/tmp/opencode/ferready-parcel-visibility";
mkdirSync(out, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    for (const [width, height, reducedMotion = "no-preference"] of [
      [1280, 720], [1366, 768], [1440, 900], [1600, 900], [1920, 1080],
      [1280, 720, "reduce"], [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion });
      await page.goto(`${origin}/p/104412-a12-rot-1`, { waitUntil: "networkidle" });
      const chapter = page.getByRole("link", { name: "A tu caja", exact: true });
      await chapter.click();
      await page.waitForFunction(() => {
        const root = document.querySelector(".product-journey");
        return root.dataset.phase === "3" && root.dataset.packed === "true";
      });
      const bounds = await page.evaluate(() => {
        const geometry = (selector) => document.querySelector(selector).getBoundingClientRect();
        const front = geometry(".parcel-front");
        const visual = geometry(".journey-visual");
        const controls = geometry(".product-purchase .buy-controls");
        const progress = document.querySelector(".journey-progress");
        const bottom = getComputedStyle(progress).display === "none"
          ? innerHeight : Math.min(innerHeight, progress.getBoundingClientRect().top);
        return {
          front: { top: front.top, bottom: front.bottom, left: front.left, right: front.right },
          controlsBottom: controls.bottom,
          copyFits: geometry(".journey-checkout p").bottom <= geometry(".journey-chapters").bottom + 1,
          separated: front.left >= controls.right || front.bottom <= controls.top,
          clipBottom: Math.min(bottom, visual.bottom),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      const id = `${width}x${height}-${reducedMotion}`;
      await page.screenshot({ path: `${out}/${id}.png` });
      assert.ok(bounds.front.top >= 0 && bounds.front.bottom <= bounds.clipBottom + 1, `${id}: ${JSON.stringify(bounds)}`);
      assert.ok(bounds.separated && !bounds.overflow, `${id}: ${JSON.stringify(bounds)}`);
      if (width > 760) assert.ok(bounds.copyFits && bounds.controlsBottom <= height, `${id}: ${JSON.stringify(bounds)}`);
      console.log(id, `parcel bottom ${Math.round(bounds.front.bottom)} / ${Math.round(bounds.clipBottom)} px`);
    }
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
