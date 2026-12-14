import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEMO_SPONSOR, CURATED_SPONSORS, curatedSponsors, mergeBoardRows,
  boardStats, explorerRows, isStellarAddress,
} from "../src/quest.js";

const W = "GAXLEDY6SCGAI5Y7LRCEGHPNU34EFYVD3IZMW2RQRDHLAH7OSJWPHOWV";
const S2 = "GAZ2V5CIBUG6CL45WHWMKYG3WQM5ZDXJCPN3DKMCELUAWEHDAG7U4TAG";
const NOW = 1_700_000_000, DAY = 86400;

function record(id, sponsor, amount, expiresAtUnix, asset = "native") {
  return { id, amount, asset, sponsor,
    claimants: [
      { destination: W, predicate: { abs_before_epoch: String(expiresAtUnix) } },
      { destination: sponsor, predicate: { not: { abs_before_epoch: String(expiresAtUnix) } } }] };
}

test("curated registry: shipped entries are real, labelled, checksum-valid", () => {
  const registry = curatedSponsors();
  assert.ok(registry.length >= 1);
  assert.equal(registry[0].address, DEMO_SPONSOR);
  for (const entry of registry) {
    assert.ok(isStellarAddress(entry.address), entry.address);
    assert.ok(entry.label.length > 0);
    assert.ok(!/placeholder|example|todo/i.test(entry.label + entry.note));
  }
  assert.equal(CURATED_SPONSORS[0].address, DEMO_SPONSOR);
});

test("curatedSponsors: dedupe, label fallback/trim, bad entries throw", () => {
  const out = curatedSponsors([
    { address: DEMO_SPONSOR, label: "  Demo  " },
    { address: DEMO_SPONSOR, label: "duplicate label loses" },
    S2, // bare address string: label falls back to shortened form
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].label, "Demo");
  assert.equal(out[1].label, `${S2.slice(0, 6)}…${S2.slice(-4)}`);
  assert.throws(() => curatedSponsors([]), /non-empty/);
  assert.throws(() => curatedSponsors([{ address: "G" + "A".repeat(55) }]), /checksum/);
  assert.throws(() => curatedSponsors([{ label: "no address" }]), /checksum/);
  assert.throws(
    () => curatedSponsors(Array.from({ length: 13 }, () => DEMO_SPONSOR)), /cap/);
});

test("mergeBoardRows: annotate sponsor, dedupe by id, soonest expiry first", () => {
  const demoRows = explorerRows([
    record("aa".repeat(36), DEMO_SPONSOR, "5.0000000", NOW + 20 * DAY),
    record("bb".repeat(36), DEMO_SPONSOR, "2.0000000", NOW + 3 * DAY),
  ], NOW);
  const otherRows = explorerRows([
    record("cc".repeat(36), S2, "7.0000000", NOW + 10 * DAY),
    record("bb".repeat(36), S2, "2.0000000", NOW + 3 * DAY), // same quest, second listing
  ], NOW);
  const merged = mergeBoardRows([
    { sponsor: DEMO_SPONSOR, label: "Demo", rows: demoRows },
    { sponsor: S2, label: "Other", rows: otherRows },
  ]);
  assert.deepEqual(merged.map((r) => r.id),
    ["bb".repeat(36), "cc".repeat(36), "aa".repeat(36)]);
  assert.equal(merged[0].sponsorLabel, "Demo"); // first listing wins the dedupe
  assert.equal(merged[0].boardSponsor, DEMO_SPONSOR);
  assert.equal(merged[1].sponsorLabel, "Other");
  assert.deepEqual(mergeBoardRows([]), []);
  assert.deepEqual(mergeBoardRows([{ sponsor: DEMO_SPONSOR, rows: [] }]), []);
});

test("boardStats: sponsors + open/claimable/expiring/total locked", () => {
  const rows = mergeBoardRows([
    { sponsor: DEMO_SPONSOR, label: "Demo", rows: explorerRows([
      record("aa".repeat(36), DEMO_SPONSOR, "5.0000000", NOW + 3 * DAY),
      record("bb".repeat(36), DEMO_SPONSOR, "2.5000000", NOW - DAY), // expired
    ], NOW) },
    { sponsor: S2, label: "Other", rows: explorerRows([
      record("cc".repeat(36), S2, "25.0000000", NOW + 30 * DAY, `USD:${S2}`),
    ], NOW) },
  ]);
  const stats = boardStats(rows, NOW, 2);
  assert.equal(stats.sponsors, 2);
  assert.equal(stats.open, 3);
  assert.equal(stats.claimableNow, 2);
  assert.equal(stats.expired, 1);
  assert.equal(stats.expiringWithin7d, 1);
  assert.deepEqual(stats.totalLocked.map((t) => `${t.amount} ${t.asset}`),
    ["7.5 XLM", `25 USD:${S2}`]); // XLM first, issuer-distinct assets never merge
  // Sponsor count can be derived from the rows when not supplied.
  assert.equal(boardStats(rows, NOW).sponsors, 2);
  assert.equal(boardStats([], NOW).open, 0);
});
