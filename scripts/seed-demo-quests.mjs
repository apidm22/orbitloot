// OrbitLoot: seed live demo quests so the Public Quest Explorer looks
// alive with real, unclaimed testnet balances (no mock data).
//   node scripts/seed-demo-quests.mjs          seed (idempotent-safe)
//   node scripts/seed-demo-quests.mjs --check  print state + plan only
//
// Locks 8 small native-XLM quests in ONE transaction (one
// createClaimableBalance op per quest, varied amounts / winners /
// expiries, all winner-claimable through judging — none expires
// before 15 Jan 2027). Uses the existing throwaway testnet sponsor +
// winner wallets in .wallet/ (winner3/winner4 are generated there,
// mode 600, on first run). Predicate logic is imported from
// src/quest.js — the single implementation, no copy here.
//
// Idempotent-safe: queries Horizon for the sponsor's open demo quests
// first and REFUSES to double-seed if >= 6 are already open (prints
// the current state instead, exits 0). Testnet only; secrets only in
// .wallet/, never printed. On a successful seed it writes the internal
// record DEMO-QUESTS.md (exclude from the public repo).
import { Operation, Asset, Claimant } from "@stellar/stellar-sdk";
import { writeFileSync } from "node:fs";
import {
  validateQuest, questFromBalance, parsePredicate, sdkClaimants,
  horizonSponsorUrl, nextExplorerUrl, explorerRows, EXPLORER_MAX_PAGES,
} from "../src/quest.js";
import { HORIZON, server, loadOrCreate, ensureFunded, submit, explorerTx } from "./lib.mjs";

const checkOnly = process.argv.includes("--check");
const now = () => Math.floor(Date.now() / 1000);
const iso = (unix) => new Date(unix * 1000).toISOString();
const MIN_EXPIRY_UNIX = Math.floor(Date.parse("2027-01-15T00:00:00Z") / 1000);
const REFUSE_AT = 6;

// Varied amounts (all unique, so Horizon records match the plan 1:1),
// varied expiries, winners rotated across the throwaway winner wallets.
const PLAN = [
  { amount: "2",  winnerSlot: "winner",  expires: "2027-01-20T00:00:00Z" },
  { amount: "3",  winnerSlot: "winner2", expires: "2027-01-27T00:00:00Z" },
  { amount: "5",  winnerSlot: "winner3", expires: "2027-02-03T00:00:00Z" },
  { amount: "8",  winnerSlot: "winner4", expires: "2027-01-20T00:00:00Z" },
  { amount: "10", winnerSlot: "winner",  expires: "2027-01-27T00:00:00Z" },
  { amount: "4",  winnerSlot: "winner2", expires: "2027-02-03T00:00:00Z" },
  { amount: "6",  winnerSlot: "winner3", expires: "2027-01-20T00:00:00Z" },
  { amount: "12", winnerSlot: "winner4", expires: "2027-01-27T00:00:00Z" },
];
const TOTAL_XLM = PLAN.reduce((s, q) => s + Number(q.amount), 0);

/** All claimable balances sponsored by `sponsor`, paginated like the Explorer. */
async function sponsorRecords(sponsor) {
  const records = [];
  let url = horizonSponsorUrl(HORIZON, sponsor);
  for (let page = 0; page < EXPLORER_MAX_PAGES && url; page++) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Horizon sponsor query failed: HTTP ${r.status}`);
    const body = await r.json();
    records.push(...body._embedded.records);
    url = nextExplorerUrl(body, HORIZON);
  }
  return records;
}

/** Open demo quests = native XLM, winner can still claim, expiry at/after
 *  15 Jan 2027 (claimable through judging). Expired/issued/short-dated
 *  balances don't count toward the double-seed guard. */
function openDemoQuests(records, nowUnix) {
  return explorerRows(records, nowUnix).filter(
    (q) => q.asset === "XLM" && q.state === "claimable-by-winner" &&
      q.expiresAtUnix !== null && q.expiresAtUnix >= MIN_EXPIRY_UNIX);
}

function printState(rows) {
  console.log(`open demo quests for sponsor: ${rows.length}`);
  for (const q of rows) {
    console.log(
      `  ${q.id}  ${q.amount} XLM  winner=${q.winner}  expires=${iso(q.expiresAtUnix)}  ${q.state}`);
  }
}

const sponsor = loadOrCreate("sponsor");
console.log(`sponsor (throwaway testnet): ${sponsor.publicKey()}`);

const preRecords = await sponsorRecords(sponsor.publicKey());
const preOpen = openDemoQuests(preRecords, now());
printState(preOpen);

if (preOpen.length >= REFUSE_AT) {
  console.log(
    `\nREFUSING to double-seed: ${preOpen.length} open demo quests already ` +
    `on Horizon (>= ${REFUSE_AT}). No transaction submitted.`);
  console.log("SUMMARY " + JSON.stringify({
    seeded: false, reason: "already-seeded", sponsor: sponsor.publicKey(),
    openDemoQuests: preOpen.map((q) => ({
      balanceId: q.id, amount: q.amount, winner: q.winner,
      expiresAt: iso(q.expiresAtUnix), state: q.state,
    })),
  }, null, 2));
  process.exit(0);
}

console.log(`\nplan: lock ${PLAN.length} quests (${TOTAL_XLM} XLM total) in ONE tx:`);
for (const q of PLAN) console.log(`  ${q.amount} XLM -> ${q.winnerSlot}, expires ${q.expires}`);
if (checkOnly) {
  console.log("\n--check: no wallets created, no transaction submitted.");
  process.exit(0);
}

// Winners: existing throwaway winner/winner2 + generated winner3/winner4
// (loadOrCreate stores them mode 600 in .wallet/). Fund via Friendbot so
// each winner account exists and could actually claim.
const winners = {};
for (const slot of [...new Set(PLAN.map((q) => q.winnerSlot))]) {
  winners[slot] = loadOrCreate(slot);
  await ensureFunded(winners[slot], slot);
}
await ensureFunded(sponsor, "sponsor");

// Sponsor must cover the locked total plus fees/reserve headroom. If it
// lacks testnet XLM, try Friendbot (works for a fresh account; an existing
// low-balance account may reject it — then fail closed, never retry-loop).
async function sponsorXlm() {
  const acct = await server.loadAccount(sponsor.publicKey());
  return Number(acct.balances.find((b) => b.asset_type === "native")?.balance ?? 0);
}
let balance = await sponsorXlm();
console.log(`sponsor balance: ${balance} XLM (need ${TOTAL_XLM} + headroom)`);
if (balance < TOTAL_XLM + 5) {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${sponsor.publicKey()}`);
  console.log(`Friendbot top-up attempt: HTTP ${res.status}`);
  balance = await sponsorXlm();
  console.log(`sponsor balance after Friendbot: ${balance} XLM`);
  if (balance < TOTAL_XLM + 5) {
    throw new Error(`sponsor lacks testnet XLM (${balance} < ${TOTAL_XLM + 5}); not seeding`);
  }
}

// Validate every quest through the shared logic (checksum addresses,
// amount bounds, future expiry) and build the batch. Varied expiries mean
// validateBatch (single shared expiry) doesn't apply; claimant predicates
// still come from sdkClaimants()/claimantSpecs() in src/quest.js.
const quests = PLAN.map((q) => validateQuest({
  amount: q.amount,
  winner: winners[q.winnerSlot].publicKey(),
  sponsor: sponsor.publicKey(),
  expiresAtUnix: Math.floor(Date.parse(q.expires) / 1000),
  nowUnix: now(),
}));
for (const q of quests) {
  if (q.expiresAtUnix < MIN_EXPIRY_UNIX) throw new Error("plan expiry before 15 Jan 2027");
}

const preIds = new Set(preRecords.map((r) => r.id));
const lockTx = await submit(sponsor, quests.map((q) =>
  Operation.createClaimableBalance({
    asset: Asset.native(), amount: q.amount, claimants: sdkClaimants(Claimant, q),
  })), `seed ${quests.length} demo quests (${TOTAL_XLM} XLM) in ONE tx`);

// Verify on Horizon: tx really carried N operations; sponsor query returns
// every new balance; each record matches amount/sponsor/winner/predicates/
// expiry. Poll briefly for Horizon ingestion — never resubmit on a lag.
const opsRes = await fetch(`${HORIZON}/transactions/${lockTx.hash}/operations`);
if (!opsRes.ok) throw new Error(`Horizon tx operations query failed: HTTP ${opsRes.status}`);
const ops = (await opsRes.json())._embedded.records;
console.log(`lock tx operations on Horizon: ${ops.length} (${ops.map((o) => o.type).join(", ")})`);
if (ops.length !== quests.length) throw new Error(`expected ${quests.length} operations, got ${ops.length}`);

let newRecords = [];
for (let attempt = 0; attempt < 12; attempt++) {
  const records = await sponsorRecords(sponsor.publicKey());
  newRecords = records.filter((r) => !preIds.has(r.id));
  if (newRecords.length >= quests.length) break;
  await new Promise((r) => setTimeout(r, 2500));
}
if (newRecords.length !== quests.length) {
  throw new Error(
    `sponsor query returned ${newRecords.length} new balances, expected ${quests.length} ` +
    `(lock tx ${lockTx.hash} — verify on Horizon before any retry; do NOT resubmit blindly)`);
}

const verified = [];
for (const [i, q] of quests.entries()) {
  const matches = newRecords.filter((r) =>
    Number(r.amount) === Number(q.amount) && r.sponsor === q.sponsor &&
    questFromBalance(r, now()).winner === q.winner &&
    questFromBalance(r, now()).expiresAtUnix === q.expiresAtUnix);
  if (matches.length !== 1) {
    throw new Error(`quest ${i + 1} (${q.amount} XLM): ${matches.length} Horizon matches, expected 1`);
  }
  const record = matches[0];
  // Individual lookup must also resolve (not just the sponsor list).
  const one = await fetch(`${HORIZON}/claimable_balances/${record.id}`);
  if (!one.ok) throw new Error(`balance ${record.id} lookup failed: HTTP ${one.status}`);
  const rec = await one.json();
  const view = questFromBalance(rec, now());
  const winnerPred = rec.claimants.find((c) => c.destination === q.winner);
  const sponsorPred = rec.claimants.find((c) => c.destination === q.sponsor);
  const wp = parsePredicate(winnerPred?.predicate);
  const sp = parsePredicate(sponsorPred?.predicate);
  const checks = {
    amount: rec.amount === q.amount,
    assetNative: rec.asset === "native",
    sponsor: rec.sponsor === q.sponsor,
    winnerPredicateBeforeExpiry: wp.kind === "before" && wp.expiresAtUnix === q.expiresAtUnix,
    sponsorPredicateNotBeforeExpiry: sp.kind === "not-before" && sp.expiresAtUnix === q.expiresAtUnix,
    stateClaimableByWinner: view.state === "claimable-by-winner",
    inSponsorQuery: newRecords.some((r) => r.id === rec.id),
  };
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  if (failed.length) throw new Error(`balance ${rec.id} failed checks: ${failed.join(", ")}`);
  verified.push({
    balanceId: rec.id, amount: rec.amount, winner: q.winner,
    winnerSlot: PLAN[i].winnerSlot, expiresAt: iso(q.expiresAtUnix),
    state: view.state, checks,
  });
  console.log(
    `verified ${rec.id}: ${rec.amount} XLM winner=${q.winner} expires=${iso(q.expiresAtUnix)} ${view.state}`);
}

const postOpen = openDemoQuests(await sponsorRecords(sponsor.publicKey()), now());
printState(postOpen);

const summary = {
  seeded: true, sponsor: sponsor.publicKey(), lockTx: lockTx.hash,
  lockTxExplorer: explorerTx(lockTx.hash), operations: ops.length,
  totalXlm: TOTAL_XLM, quests: verified,
  openDemoQuestsAfter: postOpen.length,
};

// Internal record (exclude from public repo — see .gitignore).
const md = `# OrbitLoot demo quests — internal record (EXCLUDE from public repo)

Seeded ${new Date().toISOString()} by \`scripts/seed-demo-quests.mjs\` on Stellar
**testnet only** (testnet XLM has no value). Throwaway sponsor/winner wallets
live in \`.wallet/\` (mode 600, never print/commit keys). Re-running the script
refuses to double-seed while >= ${REFUSE_AT} open demo quests exist.

- Sponsor: \`${summary.sponsor}\`
- Lock tx (one transaction, ${ops.length} createClaimableBalance operations, ${TOTAL_XLM} XLM total):
  \`${lockTx.hash}\` — ${explorerTx(lockTx.hash)}
- Horizon verification: sponsor query \`claimable_balances?sponsor=…\` returned all
  ${verified.length} new balances (${postOpen.length} open demo quests total incl. the earlier
  15 Jan 2027 demo quest); each balance also fetched individually and checked for
  exact amount, native asset, sponsor, winner \`beforeAbsoluteTime(expiry)\` predicate,
  sponsor \`not(beforeAbsoluteTime(expiry))\` predicate, and
  \`claimable-by-winner\` state. All checks passed.

| Amount (XLM) | Winner (throwaway) | Expires (UTC) | Balance id |
|---|---|---|---|
${verified.map((q) => `| ${q.amount} | \`${q.winner}\` (${q.winnerSlot}) | ${q.expiresAt} | \`${q.balanceId}\` |`).join("\n")}
`;
writeFileSync(new URL("../DEMO-QUESTS.md", import.meta.url), md);
console.log("\nwrote DEMO-QUESTS.md (internal, exclude from repo)");
console.log("SUMMARY " + JSON.stringify(summary, null, 2));
