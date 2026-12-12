const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// The wrappers run every assets/*.js helper from ~/.safe-pnpm with the host
// node, and refuse when one is missing. A helper that setup or update does not
// copy there would refuse every install after the next update.
const ROOT = path.join(__dirname, "..");
const HELPERS = fs
  .readdirSync(path.join(ROOT, "assets"))
  .filter((f) => f.endsWith(".js"))
  .sort();

function baseAssets(command) {
  const src = fs.readFileSync(
    path.join(ROOT, "lib", "commands", `${command}.js`),
    "utf8",
  );
  const m = src.match(/const BASE_ASSET_FILES = \[([^\]]*)\];/);
  assert.ok(m, `${command}.js has no BASE_ASSET_FILES list`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

for (const command of ["setup", "update", "doctor"]) {
  test(`${command} lists every assets/*.js helper`, () => {
    assert.ok(HELPERS.length > 0);
    const listed = baseAssets(command);
    assert.deepEqual(
      HELPERS.filter((f) => !listed.includes(f)),
      [],
    );
  });
}
