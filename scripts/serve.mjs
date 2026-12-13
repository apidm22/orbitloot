// OrbitLoot demo server — zero build step.
//   GET  /                              the game (public/index.html)
//   GET  /vendor/stellar-sdk.min.js     browser SDK from node_modules, if installed
//   GET  /api/health                    { ok, network, attester }
//   POST /api/attest  {game,level,score,winner,bind?} -> signed attestation
//                     (plausible scores only; score=99 is refused)
//   POST /api/verify  {payload,signature,attester,consume?,expectedWinner?,
//                      expectedBind?} -> { valid, reason? }
//                     consume:true burns the one-time nonce (lock flow);
//                     replaying the same attestation is then rejected.
// Testnet only. If `npm install` hasn't run, the game and Horizon lookup
// still work; attestation + in-browser wallet signing degrade gracefully.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const PORT = Number(process.env.PORT) || 4173;

const html = await readFile(new URL("../public/index.html", import.meta.url));
const questJs = await readFile(new URL("../src/quest.js", import.meta.url));
const sdkPath = new URL("../node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js", import.meta.url);
const sdkJs = existsSync(sdkPath) ? await readFile(sdkPath) : null;

let attest = null;
try {
  const mod = await import("../src/attest.js");
  const keypair = mod.loadOrCreateAttester();
  attest = { service: new mod.AttestationService(keypair), keypair };
  console.log(`Win attester (testnet): ${keypair.publicKey()}`);
} catch {
  console.log("Attestation disabled (run `npm install` to enable). Game still works.");
}

function json(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new Error("body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(html);
    }
    if (req.method === "GET" && url.pathname === "/quest.js") {
      // Same pure logic the tests cover — no duplicated client copy.
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(questJs);
    }
    if (req.method === "GET" && url.pathname === "/vendor/stellar-sdk.min.js") {
      if (!sdkJs) { res.writeHead(404); return res.end("SDK not installed — run npm install"); }
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(sdkJs);
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      return json(res, 200, {
        ok: true, network: "testnet",
        attester: attest ? attest.keypair.publicKey() : null,
        sdk: Boolean(sdkJs),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/attest") {
      if (!attest) return json(res, 503, { error: "attestation unavailable — run npm install" });
      const { game, level, score, winner, bind } = await readJson(req);
      try {
        return json(res, 200, attest.service.sign({ game, level, score, winner, bind }));
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/verify") {
      if (!attest) return json(res, 503, { error: "verification unavailable — run npm install" });
      const body = await readJson(req);
      const { valid, reason, consumed } = attest.service.verify(body);
      return json(res, 200, { valid, reason: reason || null, consumed: Boolean(consumed) });
    }
    res.writeHead(404); res.end("not found");
  } catch (e) {
    json(res, 400, { error: e.message });
  }
}).on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use — stop the other process or run: PORT=4174 npm run serve`);
    process.exit(1);
  }
  throw e;
}).listen(PORT, () => console.log(`OrbitLoot demo: http://localhost:${PORT}`));
