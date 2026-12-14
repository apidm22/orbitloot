// Guards the MPP example's isolation: @stellar/mpp 0.7.1 peers stellar-sdk
// ^15.1, the main app stays on ^17.5 — never downgrade the main app for the
// example. Offline, file-only (example deps are installed separately).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(new URL(p, root), "utf8"));

test("main app stays on stellar-sdk ^17.5 (no MPP-driven downgrade)", () => {
  const pkg = readJson("package.json");
  assert.equal(pkg.dependencies["@stellar/stellar-sdk"], "^17.5.0");
  assert.deepEqual(Object.keys(pkg.dependencies), ["@stellar/stellar-sdk"]);
});

test("MPP example is isolated with its own pinned deps", () => {
  const ex = readJson("examples/agent-mpp/package.json");
  assert.equal(ex.private, true);
  assert.equal(ex.dependencies["@stellar/mpp"], "0.7.1");
  assert.equal(ex.dependencies["@stellar/stellar-sdk"], "^15.1.0");
  assert.equal(ex.dependencies.mppx, "0.6.29");
  for (const f of ["lib.mjs", "server.mjs", "client.mjs", "demo.mjs",
                   "selftest.mjs", "README.md", ".gitignore"]) {
    assert.ok(existsSync(new URL(`examples/agent-mpp/${f}`, root)), f);
  }
  const ignore = readFileSync(new URL("examples/agent-mpp/.gitignore", root), "utf8");
  assert.match(ignore, /node_modules\//);
  assert.match(ignore, /\.wallet\//);
});
