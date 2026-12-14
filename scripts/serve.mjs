// OrbitLoot demo + agent/community API server — zero build step.
//   GET  /                              the game (public/index.html)
//   GET  /quest.js, /widget.js          shared logic + embeddable widget
//   GET  /vendor/stellar-sdk.min.js     browser SDK from node_modules, if installed
//   GET  /api                           endpoint index (agent discovery)
//   GET  /api/health                    { ok, version, network, attester, endpoints }
//   GET  /api/quests?sponsor=G…[&filter=all|claimable|expired]
//                                       live Horizon open quests + stats + claim links
//   GET  /api/quest/<balanceId>         one quest (404 = claimed/gone)
//   POST /api/quest/prepare             {sponsor,winner,amount,asset?,expiryDays?|
//                                        expiresAtUnix?|expiresInMinutes?,baseUrl?}
//                                       -> UNSIGNED lock XDR + summary + links.
//                                       Sponsor signs in Freighter; no keys here.
//   POST /api/onboard/prepare           {sponsor,winner,asset?,startingBalanceXlm?}
//                                       -> UNSIGNED winner-onboarding XDR
//                                       (create_account + sponsored trustline);
//                                       sponsor signs, winner co-signs if issued.
//   POST /api/attest  {game,level,score,winner,bind?} -> signed attestation
//                     (plausible scores only; score=99 is refused)
//   POST /api/verify  {payload,signature,attester,consume?,expectedWinner?,
//                      expectedBind?} -> { valid, reason? }
// Testnet only. If `npm install` hasn't run, the game, Horizon reads and
// widget still work; attestation + prepare degrade with a clear 503.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import {
  isStellarAddress, explorerRows, filterExplorerRows, explorerStats,
} from "../src/quest.js";
import {
  fetchSponsorRecords, fetchQuestRecord, loadAccountSequence,
} from "../src/horizon.js";
import {
  VERSION, NETWORK, HORIZON_TESTNET, apiQuestView, normalizeBaseUrl,
  sponsorBoardLink,
} from "../src/agent.js";

const PORT = Number(process.env.PORT) || 4173;
const HORIZON = process.env.ORBITLOOT_HORIZON || HORIZON_TESTNET;
const APP_BASE = process.env.ORBITLOOT_BASE_URL || null; // else request origin

const html = await readFile(new URL("../public/index.html", import.meta.url));
const questJs = await readFile(new URL("../src/quest.js", import.meta.url));
const widgetJs = await readFile(new URL("../public/widget.js", import.meta.url));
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
let prepareQuest = null;
let prepareOnboarding = null;
try {
  ({ prepareQuest, prepareOnboarding } = await import("../src/prepare.js"));
} catch {
  console.log("Quest prepare disabled (run `npm install` to enable). Reads still work.");
}

const ENDPOINTS = [
  "GET /api/health", "GET /api/quests?sponsor=G…", "GET /api/quest/<balanceId>",
  "POST /api/quest/prepare", "POST /api/onboard/prepare",
  "POST /api/attest", "POST /api/verify", "GET /widget.js",
];

function json(res, code, obj) {
  res.writeHead(code, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
  });
  res.end(JSON.stringify(obj));
}
function text(res, code, body, type) {
  res.writeHead(code, { "content-type": type, "access-control-allow-origin": "*" });
  res.end(body);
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

function appBase(req) {
  if (APP_BASE) return normalizeBaseUrl(APP_BASE);
  return normalizeBaseUrl(`http://${req.headers.host || `localhost:${PORT}`}/`);
}

// Sponsor quests / balance lookup / account sequence: shared Horizon
// client (src/horizon.js) — same code the MCP server uses.
const fetchSponsorQuests = (sponsor) => fetchSponsorRecords(sponsor, { horizon: HORIZON });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
      });
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/") {
      return text(res, 200, html, "text/html; charset=utf-8");
    }
    if (req.method === "GET" && url.pathname === "/quest.js") {
      // Same pure logic the tests cover — no duplicated client copy.
      return text(res, 200, questJs, "text/javascript");
    }
    if (req.method === "GET" && url.pathname === "/widget.js") {
      return text(res, 200, widgetJs, "text/javascript");
    }
    if (req.method === "GET" && url.pathname === "/vendor/stellar-sdk.min.js") {
      if (!sdkJs) { res.writeHead(404); return res.end("SDK not installed — run npm install"); }
      return text(res, 200, sdkJs, "text/javascript");
    }
    if (req.method === "GET" && (url.pathname === "/api" || url.pathname === "/api/")) {
      return json(res, 200, {
        ok: true, name: "OrbitLoot agent/community API", version: VERSION,
        network: NETWORK, horizon: HORIZON, endpoints: ENDPOINTS,
        note: "Testnet only. Prepare returns UNSIGNED XDR — the sponsor signs; no keys are held here.",
      });
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      return json(res, 200, {
        ok: true, version: VERSION, network: NETWORK,
        attester: attest ? attest.keypair.publicKey() : null,
        sdk: Boolean(sdkJs), prepare: Boolean(prepareQuest), endpoints: ENDPOINTS,
      });
    }
    if (req.method === "GET" && url.pathname === "/api/quests") {
      const sponsor = url.searchParams.get("sponsor") || "";
      if (!isStellarAddress(sponsor)) {
        return json(res, 400, { error: "sponsor query param must be a valid Stellar G-address (checksum)" });
      }
      const filter = url.searchParams.get("filter") || "all";
      if (!["all", "claimable", "expired"].includes(filter)) {
        return json(res, 400, { error: "filter must be all | claimable | expired" });
      }
      try {
        const { records, truncated } = await fetchSponsorQuests(sponsor);
        const nowUnix = Math.floor(Date.now() / 1000);
        const rows = explorerRows(records, nowUnix);
        const base = appBase(req);
        return json(res, 200, {
          ok: true, network: NETWORK, sponsor, filter, truncated,
          boardLink: sponsorBoardLink(base, sponsor),
          stats: explorerStats(rows, nowUnix),
          quests: filterExplorerRows(rows, filter).map((r) => apiQuestView(r, base)),
        });
      } catch (e) {
        return json(res, 502, { error: `Horizon lookup failed: ${e.message}` });
      }
    }
    const questMatch = /^\/api\/quest\/([0-9a-fA-F]{72})$/.exec(url.pathname);
    if (req.method === "GET" && questMatch) {
      const balanceId = questMatch[1].toLowerCase();
      try {
        const record = await fetchQuestRecord(balanceId, { horizon: HORIZON });
        if (record === null) {
          return json(res, 404, {
            ok: false, balanceId, state: "claimed",
            error: "claimed / gone — balance no longer exists on Horizon (claimed, reclaimed, or never existed)",
          });
        }
        const nowUnix = Math.floor(Date.now() / 1000);
        const [row] = explorerRows([record], nowUnix);
        return json(res, 200, { ok: true, network: NETWORK, quest: apiQuestView(row, appBase(req)) });
      } catch (e) {
        return json(res, 502, { error: `Horizon lookup failed: ${e.message}` });
      }
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/quest/")) {
      return json(res, 400, { error: "balanceId must be a 72-hex claimable-balance id" });
    }
    if (req.method === "POST" && url.pathname === "/api/quest/prepare") {
      if (!prepareQuest) return json(res, 503, { error: "prepare unavailable — run npm install" });
      const body = await readJson(req);
      if (!body.baseUrl) body.baseUrl = appBase(req);
      try {
        const prepared = await prepareQuest(body, {
          loadSequence: (sponsor) => loadAccountSequence(sponsor, { horizon: HORIZON }),
        });
        return json(res, 200, prepared);
      } catch (e) {
        const code = /Horizon HTTP/.test(e.message) ? 502 : 400;
        return json(res, code, { error: e.message });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/onboard/prepare") {
      if (!prepareOnboarding) return json(res, 503, { error: "prepare unavailable — run npm install" });
      const body = await readJson(req);
      try {
        const prepared = await prepareOnboarding(body, {
          loadSequence: (sponsor) => loadAccountSequence(sponsor, { horizon: HORIZON }),
          winnerAccountExists: async (winner) => {
            const r = await fetch(`${HORIZON}/accounts/${winner}`);
            if (r.status === 404) return false;
            if (!r.ok) throw new Error(`Horizon HTTP ${r.status} checking winner account`);
            return true;
          },
        });
        return json(res, 200, prepared);
      } catch (e) {
        const code = /Horizon HTTP/.test(e.message) ? 502 : 400;
        return json(res, code, { error: e.message });
      }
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
}).listen(PORT, () => console.log(`OrbitLoot demo + API: http://localhost:${PORT} (GET /api for endpoints)`));
