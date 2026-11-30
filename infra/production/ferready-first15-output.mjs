import { readFileSync } from "node:fs";

const [mode, release] = process.argv.slice(2);
const { products } = JSON.parse(readFileSync(new URL("../../data/project/first15-truper.json", import.meta.url)));
const expected = new Map(products.map(({ reference, handle }) => [reference, handle]));
const targetPrice = 350000;

function validate(stdout) {
  if (!["preview", "apply"].includes(mode) || !/^[a-f0-9]{40}$/.test(release) ||
      products.length !== 14 || expected.size !== 14) {
    throw new Error("Invalid mode, release or approved catalog input.");
  }

  const lines = stdout.split(/\r?\n/);
  const exactlyOne = (prefix, pattern) => {
    const matches = lines.filter((line) =>
      typeof prefix === "string" ? line.startsWith(prefix) : prefix.test(line));
    if (matches.length !== 1 || !pattern.test(matches[0])) {
      throw new Error(`Missing or invalid output: ${prefix}`);
    }
    return matches[0];
  };

  const header = exactlyOne("Catalog: ", new RegExp(`^Catalog: ${mode} \\| ${targetPrice} COP \\| release ${release}$`));
  const rows = lines.filter((line) => /^\d+ /.test(line));
  const seen = new Set();
  const counts = { create: 0, update: 0, unchanged: 0 };
  for (const row of rows) {
    const match = row.match(new RegExp(`^(\\d+) ([a-z0-9-]+): (create|update|unchanged); draft; (?:none|\\d+(?:\\.\\d+)?) → ${targetPrice} COP$`));
    const [, ref, handle, action] = match ?? [];
    if (!match || seen.has(ref) || expected.get(ref) !== handle) {
      throw new Error("Output contains a duplicate, unexpected or malformed catalog row.");
    }
    seen.add(ref);
    counts[action] += 1;
  }
  if (seen.size !== expected.size) throw new Error(`Expected 14 distinct approved rows, got ${seen.size}.`);

  const { create, update, unchanged } = counts;
  const summary = exactlyOne("Create:", new RegExp(`^Create: ${create} \\| Update: ${update} \\| Unchanged: ${unchanged}$`));
  const ending = mode === "preview"
    ? [
        exactlyOne("Drafts awaiting the selection marker:", /^Drafts awaiting the selection marker: (?:[0-9]|1[0-4])$/),
        exactlyOne("Reviewed plan SHA-256:", /^Reviewed plan SHA-256: [a-f0-9]{64}$/),
      ]
    // The backup diagnostic also starts with "Verified"; only count price reports.
    : [exactlyOne(/^Verified \S+ draft prices\b/, /^Verified 14 draft prices in Medusa\.$/)];

  return [header, ...rows, summary, ...ending].join("\n");
}

try {
  console.log(validate(readFileSync(0, "utf8")));
} catch (error) {
  console.error(`Catalog ${mode} output could not be verified: ${error.message}`);
  if (mode === "apply") console.error("Inspect Medusa state before retrying; writes may already have completed.");
  process.exitCode = 1;
}
