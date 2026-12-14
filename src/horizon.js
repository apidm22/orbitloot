// Shared Horizon (Stellar testnet) read client for the Node surfaces:
// the HTTP agent API (scripts/serve.mjs) and the MCP server (mcp/).
// One implementation of sponsor pagination / balance lookup / account
// sequence loading — the browser UI keeps its own fetch loop because
// the static bundle ships only src/quest.js. Read-only: no keys, no
// signing, no submission anywhere in this file.
import {
  horizonSponsorUrl, nextExplorerUrl, explorerRows, isBalanceId,
  EXPLORER_PAGE_SIZE, EXPLORER_MAX_PAGES,
} from "./quest.js";
import { HORIZON_TESTNET } from "./agent.js";

export { HORIZON_TESTNET };

/** Normalise a Horizon base URL: http(s) only, no credentials/query.
 *  Testnet by default; an override exists for tests/local stubs and
 *  must still be a testnet Horizon — quest XDR is testnet-passphrase
 *  by construction (src/prepare.js), so a mainnet Horizon here would
 *  only produce transactions that cannot land. */
export function normalizeHorizonBase(base) {
  const raw = base === undefined || base === null || base === ""
    ? HORIZON_TESTNET : String(base);
  let url;
  try { url = new URL(raw); } catch { throw new Error("horizon base must be a valid http(s) URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("horizon base must be a valid http(s) URL without credentials");
  }
  url.search = ""; url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

function resolveFetch(fetchFn) {
  const fn = fetchFn || globalThis.fetch;
  if (typeof fn !== "function") throw new Error("fetch is unavailable (Node >= 20 required)");
  return fn;
}

/** A sponsor's open-quest records, live from Horizon (paginated,
 *  capped at EXPLORER_MAX_PAGES pages — same caps as the Explorer). */
export async function fetchSponsorRecords(sponsor, { fetchFn, horizon } = {}) {
  const base = normalizeHorizonBase(horizon);
  const doFetch = resolveFetch(fetchFn);
  const records = [], seen = new Set();
  let url = horizonSponsorUrl(base, sponsor); // throws on bad checksum
  while (url && seen.size < EXPLORER_MAX_PAGES && !seen.has(url)) {
    seen.add(url);
    const r = await doFetch(url);
    if (!r.ok) throw new Error(`Horizon HTTP ${r.status}`);
    const page = await r.json();
    const recs = page?._embedded?.records;
    if (!Array.isArray(recs)) throw new Error("unexpected Horizon response");
    records.push(...recs);
    url = nextExplorerUrl(page, base, EXPLORER_PAGE_SIZE);
  }
  return { records, truncated: Boolean(url) };
}

/** Sponsor's open quests as Explorer rows (shared predicate logic). */
export async function fetchSponsorQuests(sponsor, { fetchFn, horizon, nowUnix } = {}) {
  const { records, truncated } = await fetchSponsorRecords(sponsor, { fetchFn, horizon });
  const now = nowUnix ?? Math.floor(Date.now() / 1000);
  return { rows: explorerRows(records, now), truncated, nowUnix: now };
}

/** One claimable-balance record, or null when Horizon 404s — a claimed
 *  or reclaimed balance no longer exists, so null = "claimed / gone". */
export async function fetchQuestRecord(balanceId, { fetchFn, horizon } = {}) {
  if (!isBalanceId(balanceId)) {
    throw new Error("balanceId must be a 72-hex claimable-balance id");
  }
  const base = normalizeHorizonBase(horizon);
  const r = await resolveFetch(fetchFn)(
    `${base}/claimable_balances/${balanceId.toLowerCase()}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Horizon HTTP ${r.status}`);
  return r.json();
}

/** Sponsor account sequence for building an unsigned lock tx.
 *  An unfunded sponsor gets a plain-English error, not a bare 404. */
export async function loadAccountSequence(sponsor, { fetchFn, horizon } = {}) {
  const base = normalizeHorizonBase(horizon);
  const r = await resolveFetch(fetchFn)(`${base}/accounts/${sponsor}`);
  if (r.status === 404) {
    throw new Error(
      "sponsor account not found on testnet — fund it first (Friendbot), then retry");
  }
  if (!r.ok) throw new Error(`Horizon HTTP ${r.status} loading sponsor account`);
  const { sequence } = await r.json();
  if (sequence === undefined || sequence === null) {
    throw new Error("unexpected Horizon response (no account sequence)");
  }
  return String(sequence);
}
