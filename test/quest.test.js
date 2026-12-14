import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateQuest, validateBatch, claimantSpecs, sdkClaimants, questState, isStellarAddress,
  levelConfig, isWinningResult, maxScore, parsePredicate, questFromBalance, sponsorQuests,
  formatCountdown, attestationPayload, parseAttestationPayload, parseAsset,
  parseDeepLink, claimLink, isBalanceId,
  DEMO_BALANCE_ID, horizonSponsorUrl, nextExplorerUrl, shortenAddress,
  shortenBalanceId, expiryLabel, explorerStatusLabel, explorerRows,
  filterExplorerRows, explorerStats,
} from "../src/quest.js";

// Real checksum-valid testnet addresses (from README proof runs).
const W = "GAXLEDY6SCGAI5Y7LRCEGHPNU34EFYVD3IZMW2RQRDHLAH7OSJWPHOWV";
const S = "GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR";
const W2 = "GBQAVMDPJL2NUM2B5QC5RSFBK64WDUDRJME2P2CPHRDLU4MWSVZZPHAB";

test("validateQuest normalises amount", () => {
  const q = validateQuest({ amountXlm: "5", winner: W, sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 });
  assert.equal(q.amount, "5.0000000");
});
test("validateQuest rejects same winner/sponsor and past expiry", () => {
  assert.throws(() => validateQuest({ amountXlm: 1, winner: W, sponsor: W, expiresAtUnix: 2000, nowUnix: 1000 }));
  assert.throws(() => validateQuest({ amountXlm: 1, winner: W, sponsor: S, expiresAtUnix: 900, nowUnix: 1000 }));
});
test("validateQuest rejects bad addresses and amounts", () => {
  assert.throws(() => validateQuest({ amountXlm: 0, winner: W, sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }));
  // Sub-stroop amounts would round to 0.0000000 and be rejected on-chain.
  assert.throws(() => validateQuest({ amountXlm: "0.00000001", winner: W, sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }));
  assert.equal(validateQuest({ amountXlm: "0.0000001", winner: W, sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }).amount, "0.0000001");
  assert.throws(() => validateQuest({ amountXlm: 1, winner: "nope", sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }));
  assert.equal(isStellarAddress(W), true);
  assert.equal(isStellarAddress("G" + "A".repeat(54)), false);
  assert.equal(isStellarAddress(null), false);
  // Regex-shaped but checksum-invalid (the old validation accepted these):
  assert.equal(isStellarAddress("G" + "A".repeat(55)), false);
  assert.equal(isStellarAddress("G" + "B".repeat(55)), false);
});
test("claimantSpecs: winner before expiry, sponsor only after", () => {
  const specs = claimantSpecs({ winner: W, sponsor: S, expiresAtUnix: 2000 });
  assert.deepEqual(specs[0].predicate, { beforeAbsoluteTime: "2000" });
  assert.deepEqual(specs[1].predicate, { not: { beforeAbsoluteTime: "2000" } });
});
test("questState transitions", () => {
  assert.equal(questState({ nowUnix: 1, expiresAtUnix: 2, claimed: false }), "claimable-by-winner");
  assert.equal(questState({ nowUnix: 3, expiresAtUnix: 2, claimed: false }), "reclaimable-by-sponsor");
  assert.equal(questState({ nowUnix: 1, expiresAtUnix: 2, claimed: true }), "claimed");
});

test("levelConfig ramps difficulty and clamps", () => {
  assert.ok(levelConfig(2).starTarget > levelConfig(1).starTarget);
  assert.ok(levelConfig(3).spawnMs < levelConfig(1).spawnMs);
  assert.ok(levelConfig(3).memoryPairs > levelConfig(1).memoryPairs);
  assert.equal(levelConfig(99).level, 3);
  assert.equal(levelConfig(0).level, 1);
});
test("isWinningResult gates both games per level", () => {
  assert.equal(isWinningResult({ game: "star-catch", level: 1, score: 12 }), true);
  assert.equal(isWinningResult({ game: "star-catch", level: 1, score: 11 }), false);
  assert.equal(isWinningResult({ game: "star-catch", level: 3, score: 12 }), false);
  assert.equal(isWinningResult({ game: "memory-match", level: 2, score: 8 }), true);
  assert.equal(isWinningResult({ game: "memory-match", level: 2, score: 7 }), false);
  assert.equal(isWinningResult({ game: "nope", level: 1, score: 999 }), false);
});
test("score caps: implausible scores are not wins (mock-judge exploit)", () => {
  // The exact exploit: POST {"score":99} must never attest.
  assert.equal(isWinningResult({ game: "star-catch", level: 1, score: 99 }), false);
  assert.equal(isWinningResult({ game: "memory-match", level: 1, score: 99 }), false);
  assert.equal(maxScore("star-catch", 1), 16); // target 12 + same-frame slack
  assert.equal(isWinningResult({ game: "star-catch", level: 1, score: 16 }), true);
  assert.equal(isWinningResult({ game: "star-catch", level: 1, score: 17 }), false);
  assert.equal(maxScore("memory-match", 3), 10); // exactly the pairs on board
  assert.equal(isWinningResult({ game: "memory-match", level: 3, score: 11 }), false);
  assert.equal(isWinningResult({ game: "star-catch", level: 1, score: 12.5 }), false);
  assert.equal(isWinningResult({ game: "star-catch", level: 99, score: 25 }), false);
  assert.equal(maxScore("star-catch", 0), null);
});

test("parsePredicate handles Horizon shapes", () => {
  assert.deepEqual(parsePredicate({ unconditional: true }), { kind: "unconditional" });
  // Real Horizon shape: ISO date + epoch seconds.
  assert.deepEqual(
    parsePredicate({ abs_before: "1970-01-01T00:33:20Z", abs_before_epoch: "2000" }),
    { kind: "before", expiresAtUnix: 2000 });
  assert.deepEqual(
    parsePredicate({ not: { abs_before: "1970-01-01T00:33:20Z", abs_before_epoch: "2000" } }),
    { kind: "not-before", expiresAtUnix: 2000 });
  assert.deepEqual(parsePredicate({ rel_before: "60" }), { kind: "other" });
  assert.deepEqual(parsePredicate(null), { kind: "other" });
});

const record = {
  id: "00000000" + "ab".repeat(32),
  amount: "5.0000000", asset: "native", sponsor: S,
  claimants: [
    { destination: W, predicate: { abs_before: "1970-01-01T00:33:20Z", abs_before_epoch: "2000" } },
    { destination: S, predicate: { not: { abs_before: "1970-01-01T00:33:20Z", abs_before_epoch: "2000" } } },
  ],
};
test("questFromBalance: claimable before expiry, reclaimable after", () => {
  const before = questFromBalance(record, 1500);
  assert.equal(before.state, "claimable-by-winner");
  assert.equal(before.winner, W);
  assert.equal(before.sponsor, S);
  assert.equal(before.asset, "XLM");
  assert.equal(before.secondsLeft, 500);
  const after = questFromBalance(record, 2500);
  assert.equal(after.state, "reclaimable-by-sponsor");
  assert.equal(after.secondsLeft, -500);
});
test("questFromBalance: unconditional and unknown predicates", () => {
  const unc = questFromBalance({ ...record, claimants: [{ destination: W, predicate: { unconditional: true } }] }, 1500);
  assert.equal(unc.state, "claimable");
  const unk = questFromBalance({ ...record, claimants: [{ destination: W, predicate: { rel_before: "60" } }] }, 1500);
  assert.equal(unk.state, "unknown");
});

test("formatCountdown", () => {
  assert.equal(formatCountdown(45), "45s");
  assert.equal(formatCountdown(125), "2m 5s");
  assert.equal(formatCountdown(3725), "1h 2m");
  assert.equal(formatCountdown(90000), "1d 1h");
  assert.equal(formatCountdown(-125), "2m 5s ago");
  assert.equal(formatCountdown(null), "—");
});

test("attestationPayload is canonical, bound, and rejects non-wins + exploits", () => {
  const p = attestationPayload({ game: "star-catch", level: 1, score: 15, winner: W, issuedAtUnix: 1700000000, nonce: "abc123", bind: "lock-xyz" });
  assert.equal(p, ["orbitloot-win-v2", "game=star-catch", "level=1", "score=15",
    `winner=${W}`, "issuedAt=1700000000", "nonce=abc123", "bind=lock-xyz"].join("\n"));
  assert.deepEqual(parseAttestationPayload(p),
    { game: "star-catch", level: 1, score: 15, winner: W, issuedAtUnix: 1700000000, nonce: "abc123", bind: "lock-xyz" });
  assert.throws(() => attestationPayload({ game: "star-catch", level: 1, score: 3, winner: W, issuedAtUnix: 1, nonce: "x" }));
  // Exploit regression: plausible winner, impossible score.
  assert.throws(() => attestationPayload({ game: "star-catch", level: 1, score: 99, winner: W, issuedAtUnix: 1, nonce: "x" }), /plausible maximum/);
  assert.throws(() => attestationPayload({ game: "memory-match", level: 1, score: 7, winner: W, issuedAtUnix: 1, nonce: "x" }), /plausible maximum/);
  assert.throws(() => attestationPayload({ game: "star-catch", level: 9, score: 15, winner: W, issuedAtUnix: 1, nonce: "x" }));
  // Tampered payloads do not parse (score inflated after signing, extra field).
  assert.equal(parseAttestationPayload(p.replace("score=15", "score=99")), null);
  assert.equal(parseAttestationPayload(p + "\nextra=1"), null);
  assert.equal(parseAttestationPayload(p.replace("bind=lock-xyz", "bind=lock-xyz\nbind=other")), null);
});

test("StrKey checksum: typo'd address rejected everywhere", () => {
  const typo = W.slice(0, 12) + (W[12] === "A" ? "B" : "A") + W.slice(13);
  assert.equal(isStellarAddress(typo), false);
  assert.throws(() => validateQuest({ amountXlm: 1, winner: typo, sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }), /checksum/);
  assert.throws(() => parseAsset(`USD:${typo}`), /checksum/);
  assert.equal(parseDeepLink(`?sponsor=${typo}`).sponsor, null);
});

test("sdkClaimants uses the shared claimantSpecs (no duplicated predicates)", () => {
  const calls = [];
  class FakeClaimant {
    constructor(dest, pred) { this.dest = dest; this.pred = pred; }
    static predicateBeforeAbsoluteTime(t) { calls.push(["before", t]); return { before: t }; }
    static predicateNot(p) { calls.push(["not", p]); return { not: p }; }
  }
  const [w, s] = sdkClaimants(FakeClaimant, { winner: W, sponsor: S, expiresAtUnix: 2000 });
  assert.equal(w.dest, W); assert.deepEqual(w.pred, { before: "2000" });
  assert.equal(s.dest, S); assert.deepEqual(s.pred, { not: { before: "2000" } });
});

test("parseAsset: XLM native, issued asset, garbage rejected", () => {
  assert.equal(parseAsset("XLM").native, true);
  assert.equal(parseAsset(undefined).code, "XLM");
  const usd = parseAsset(`USD:${S}`);
  assert.deepEqual([usd.code, usd.issuer, usd.native], ["USD", S, false]);
  assert.throws(() => parseAsset("USD"));
  assert.throws(() => parseAsset("TOOLONGCODE13:" + S));
  const q = validateQuest({ amount: "2.5", asset: `USD:${S}`, winner: W, sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 });
  assert.equal(q.asset.code, "USD"); assert.equal(q.amount, "2.5000000");
});

test("validateBatch: multi-winner, totals, dupes and cap rejected", () => {
  const b = validateBatch({ prizes: [{ winner: W, amount: 5 }, { winner: W2, amount: "2.5" }],
    sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 });
  assert.equal(b.quests.length, 2); assert.equal(b.total, "7.5000000");
  assert.throws(() => validateBatch({ prizes: [{ winner: W, amount: 1 }, { winner: W, amount: 1 }],
    sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }), /duplicate/);
  assert.throws(() => validateBatch({ prizes: [], sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }));
  assert.throws(() => validateBatch({ prizes: [{ winner: S, amount: 1 }],
    sponsor: S, expiresAtUnix: 2000, nowUnix: 1000 }), /differ/);
});

test("deep links: balance + sponsor parsing, invalid dropped", () => {
  const id = "00000000" + "ab".repeat(32);
  assert.deepEqual(parseDeepLink(`?balance=${id}`), { balanceId: id, sponsor: null });
  assert.deepEqual(parseDeepLink(`?sponsor=${S}`), { balanceId: null, sponsor: S });
  assert.deepEqual(parseDeepLink("?balance=nope&sponsor=bad"), { balanceId: null, sponsor: null });
  assert.deepEqual(parseDeepLink(""), { balanceId: null, sponsor: null });
  assert.equal(isBalanceId(id.toUpperCase()), true);
  assert.equal(claimLink("https://example.com/app?x=1", id),
    `https://example.com/app?x=1&balance=${id}`);
  assert.throws(() => claimLink("https://example.com", "nope"));
});

test("sponsorQuests: only own quests, soonest expiry first", () => {
  const mk = (sponsor, expiry, id) => ({ id, amount: "1.0000000", asset: "native", sponsor,
    claimants: [
      { destination: W, predicate: { abs_before_epoch: String(expiry) } },
      { destination: sponsor, predicate: { not: { abs_before_epoch: String(expiry) } } }] });
  const out = sponsorQuests([mk(S, 3000, "a"), mk(W2, 2500, "b"), mk(S, 2000, "c")], S, 1500);
  assert.deepEqual(out.map(q => q.id), ["c", "a"]);
  assert.equal(out[0].state, "claimable-by-winner");
  assert.throws(() => sponsorQuests([], "bad", 1500), /checksum/);
});

// ------------------------------------------------------- Quest Explorer
const mkQuest = (id, expiry, { amount = "1.0000000", asset = "native", winner = W, sponsor = S } = {}) => ({
  id, amount, asset, sponsor,
  claimants: expiry === null
    ? [{ destination: winner, predicate: { unconditional: true } }]
    : [{ destination: winner, predicate: { abs_before_epoch: String(expiry) } },
       { destination: sponsor, predicate: { not: { abs_before_epoch: String(expiry) } } }],
});
const NOW = 1_700_000_000, DAY = 86400;

test("explorerRows: status, expiry label, shortening, soonest expiry first", () => {
  const rows = explorerRows([
    mkQuest("b".repeat(72), NOW + 30 * DAY),
    mkQuest("a".repeat(72), NOW + 12 * DAY + 4 * 3600, { amount: "5.0000000" }),
  ], NOW);
  assert.deepEqual(rows.map(r => r.id[0]), ["a", "b"]);
  assert.equal(rows[0].state, "claimable-by-winner");
  assert.equal(rows[0].statusLabel, "🟢 Claimable by winner");
  assert.equal(rows[0].expiryLabel, "expires in 12d 4h");
  assert.equal(rows[0].assetLabel, "XLM");
  assert.equal(rows[0].winnerShort, `${W.slice(0, 6)}…${W.slice(-4)}`);
  assert.equal(rows[0].idShort, `${"a".repeat(10)}…${"a".repeat(6)}`);
});

test("explorerRows: expired quest flips to sponsor-can-reclaim", () => {
  const [row] = explorerRows([mkQuest("c".repeat(72), NOW - 2 * DAY)], NOW);
  assert.equal(row.state, "reclaimable-by-sponsor");
  assert.equal(row.statusLabel, "🟠 Expired — sponsor can reclaim");
  assert.equal(row.expiryLabel, "expired 2d 0h ago");
});

test("explorerRows: issued asset keeps code + shortened issuer", () => {
  const [row] = explorerRows(
    [mkQuest("d".repeat(72), NOW + DAY, { amount: "25.0000000", asset: `USD:${S}` })], NOW);
  assert.equal(row.assetCode, "USD");
  assert.equal(row.assetIssuer, S);
  assert.equal(row.assetLabel, `USD:${S.slice(0, 6)}…${S.slice(-4)}`);
  assert.equal(row.asset, `USD:${S}`); // full asset string preserved for grouping
});

test("explorerRows: no-expiry (unconditional) quest sorts last, never 'expired'", () => {
  const rows = explorerRows([
    mkQuest("e".repeat(72), null),
    mkQuest("f".repeat(72), NOW + DAY),
  ], NOW);
  assert.deepEqual(rows.map(r => r.id[0]), ["f", "e"]);
  assert.equal(rows[1].state, "claimable");
  assert.equal(rows[1].expiryLabel, "no expiry");
  assert.equal(rows[1].expiresAtUnix, null);
  assert.deepEqual(filterExplorerRows(rows, "claimable").map(r => r.id[0]), ["f", "e"]);
  assert.deepEqual(filterExplorerRows(rows, "expired"), []);
});

test("filterExplorerRows: all / claimable / expired partitions", () => {
  const rows = explorerRows([
    mkQuest("1".repeat(72), NOW + DAY),
    mkQuest("2".repeat(72), NOW - DAY),
    mkQuest("3".repeat(72), null),
  ], NOW);
  assert.equal(filterExplorerRows(rows, "all").length, 3);
  assert.deepEqual(filterExplorerRows(rows, "claimable").map(r => r.id[0]), ["1", "3"]);
  assert.deepEqual(filterExplorerRows(rows, "expired").map(r => r.id[0]), ["2"]);
  assert.equal(filterExplorerRows(rows, "bogus").length, 3); // never hide quests
  assert.deepEqual(filterExplorerRows([], "claimable"), []);
});

test("explorerStats: counts, 7-day window, totals grouped by asset (exact sums)", () => {
  const rows = explorerRows([
    mkQuest("1".repeat(72), NOW + 3 * DAY, { amount: "0.1000000" }),
    mkQuest("2".repeat(72), NOW + 7 * DAY, { amount: "0.2000000" }), // boundary: inside
    mkQuest("3".repeat(72), NOW + 7 * DAY + 1, { amount: "5.0000000" }), // just outside
    mkQuest("4".repeat(72), NOW - DAY, { amount: "25.0000000", asset: `USD:${S}` }),
    mkQuest("5".repeat(72), null, { amount: "1.5000000", asset: `USD:${W2}` }),
  ], NOW);
  const stats = explorerStats(rows, NOW);
  assert.equal(stats.open, 5);
  assert.equal(stats.claimableNow, 4); // 3 timed + 1 unconditional
  assert.equal(stats.expired, 1);
  assert.equal(stats.expiringWithin7d, 2);
  // 0.1 + 0.2 + 5 = 5.3 exactly (stroop math, no float drift); the two
  // USD assets have different issuers and must NOT merge.
  assert.deepEqual(stats.totalLocked.map(t => [t.label, t.amount]), [
    ["XLM", "5.3"],
    [`USD:${W2.slice(0, 6)}…${W2.slice(-4)}`, "1.5"],
    [`USD:${S.slice(0, 6)}…${S.slice(-4)}`, "25"],
  ]);
});

test("explorerStats + rows: empty list is a clean zero state", () => {
  assert.deepEqual(explorerRows([], NOW), []);
  assert.deepEqual(explorerRows(null, NOW), []);
  assert.deepEqual(explorerStats([], NOW),
    { open: 0, claimableNow: 0, expired: 0, expiringWithin7d: 0, totalLocked: [] });
});

test("horizonSponsorUrl + pagination: sponsor filter, checksum, next-page rules", () => {
  const url = horizonSponsorUrl("https://horizon-testnet.stellar.org/", S);
  assert.equal(url,
    `https://horizon-testnet.stellar.org/claimable_balances?sponsor=${S}&limit=50&order=desc`);
  assert.throws(() => horizonSponsorUrl("https://horizon-testnet.stellar.org", "G" + "A".repeat(55)), /checksum/);
  const full = { _embedded: { records: Array(50).fill({}) },
    _links: { next: { href: "https://horizon-testnet.stellar.org/claimable_balances?cursor=abc&limit=50&order=desc&sponsor=" + S } } };
  assert.match(nextExplorerUrl(full, "https://horizon-testnet.stellar.org"), /cursor=abc/);
  // Short page = end, even though Horizon still emits a next link.
  const short = { _embedded: { records: [{}] }, _links: full._links };
  assert.equal(nextExplorerUrl(short, "https://horizon-testnet.stellar.org"), null);
  // Never follow a next link off the Horizon origin/endpoint.
  const evil = { _embedded: { records: Array(50).fill({}) },
    _links: { next: { href: "https://evil.example/claimable_balances?cursor=abc" } } };
  assert.equal(nextExplorerUrl(evil, "https://horizon-testnet.stellar.org"), null);
  assert.equal(nextExplorerUrl(null, "https://horizon-testnet.stellar.org"), null);
});

test("explorer labels: demo id valid, claimed-gone chip, shortening edges", () => {
  assert.equal(isBalanceId(DEMO_BALANCE_ID), true);
  assert.equal(explorerStatusLabel("claimed"), "⚪ Claimed / gone");
  assert.equal(explorerStatusLabel("whatever"), "⚪ Unknown predicate");
  assert.equal(expiryLabel(null), "no expiry");
  assert.equal(expiryLabel(0), "expires in 0s");
  assert.equal(shortenAddress(null), "—");
  assert.equal(shortenAddress("GSHORT"), "GSHORT");
  assert.equal(shortenBalanceId(null), "—");
});
