// Build a static-hostable bundle into dist-static/ (gitignored):
//   index.html  (paths rewritten to relative)
//   quest.js    (the shared src/quest.js, verbatim)
//   widget.js   (embeddable quest widget; imports ./quest.js beside it)
//   vendor/stellar-sdk.min.js (if installed; Freighter signing only)
// No Node server needed: games + live Horizon lookup + deep links +
// widget work; attestation/agent API need the Node server (README).
// Deploy: see docs/HOSTING.md. Nothing here needs an account to BUILD.
import { readFile, writeFile, mkdir, copyFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const out = new URL("../dist-static/", import.meta.url);
await rm(out, { recursive: true, force: true });
await mkdir(new URL("vendor/", out), { recursive: true });

let html = await readFile(new URL("public/index.html", root), "utf8");
html = html
  .replaceAll('from "/quest.js"', 'from "./quest.js"')
  .replaceAll('"/vendor/stellar-sdk.min.js"', '"./vendor/stellar-sdk.min.js"');
await writeFile(new URL("index.html", out), html);
await copyFile(new URL("src/quest.js", root), new URL("quest.js", out));
await copyFile(new URL("public/widget.js", root), new URL("widget.js", out));

const sdk = new URL("node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js", root);
if (existsSync(sdk)) {
  await copyFile(sdk, new URL("vendor/stellar-sdk.min.js", out));
  console.log("dist-static/: index.html + quest.js + widget.js + vendor/stellar-sdk.min.js");
} else {
  console.log("dist-static/: index.html + quest.js + widget.js (SDK missing — run npm install first for Freighter signing)");
}
console.log("Serve it with any static host, e.g.: npx serve dist-static  (see docs/HOSTING.md)");
