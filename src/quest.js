// OrbitLoot quest-reward logic (pure helpers, unit-tested, shared by
// browser + server + proof scripts — one implementation, no copies).
// A sponsor locks a prize as a Stellar *claimable balance*:
//   - the quest winner may claim before `expiresAtUnix`
//   - the sponsor may reclaim only after `expiresAtUnix`
// Real time-locked escrow on classic Stellar — no custom contract, no
// custodian, every step verifiable by tx hash. Works for native XLM and
// for issued assets (e.g. a stablecoin); the demo's issued asset is a
// throwaway testnet asset with no value (see README).

// ------------------------------------------------------------- StrKey
// Real StrKey checksum validation (base32 + version byte + CRC16-XModem),
// equivalent to stellar-sdk StrKey.isValidEd25519PublicKey, implemented
// in pure JS so the browser gets it without loading the SDK. A regex
// alone accepts typo'd addresses and would lock funds to nobody.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(s) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const idx = B32.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return out;
}
function crc16Xmodem(bytes) {
  let crc = 0x0000;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
    crc &= 0xffff;
  }
  return crc;
}
export function isStellarAddress(addr) {
  if (typeof addr !== "string" || !/^G[A-Z2-7]{55}$/.test(addr)) return false;
  const raw = base32Decode(addr);
  if (!raw || raw.length !== 35) return false;
  if (raw[0] !== 48) return false; // version byte: 6 << 3 (ed25519 public key)
  const expected = crc16Xmodem(raw.slice(0, 33));
  const actual = raw[33] | (raw[34] << 8); // little-endian checksum
  return expected === actual;
}
export function isBalanceId(id) {
  return typeof id === "string" && /^[0-9a-f]{72}$/i.test(id);
}

// --------------------------------------------------------------- assets
/** "XLM" (native) or "CODE:ISSUER" for an issued asset. Throws if invalid. */
export function parseAsset(spec) {
  if (spec === undefined || spec === null || spec === "" || spec === "XLM" || spec === "native") {
    return { code: "XLM", issuer: null, native: true, label: "XLM" };
  }
  const m = /^([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/.exec(String(spec).trim());
  if (!m) throw new Error("asset must be XLM or CODE:ISSUER-G-address");
  if (!isStellarAddress(m[2])) throw new Error("asset issuer is not a valid Stellar address (checksum)");
  return { code: m[1], issuer: m[2], native: false, label: `${m[1]} (issued, testnet demo)` };
}

// ---------------------------------------------------------- quest setup
function validAmount(value, field = "amount") {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`${field} must be > 0`);
  // Stellar amounts have 7 decimals; anything smaller would round to a
  // zero-value balance that Horizon rejects.
  if (amount < 0.0000001) throw new Error(`${field} below Stellar precision (0.0000001)`);
  if (amount > 10000) throw new Error(`${field} exceeds demo cap (10000)`);
  return amount.toFixed(7);
}
export function validateQuest({ amountXlm, amount, asset, winner, sponsor, expiresAtUnix, nowUnix }) {
  const amt = validAmount(amount ?? amountXlm, "amountXlm");
  const parsedAsset = parseAsset(asset);
  for (const [name, addr] of [["winner", winner], ["sponsor", sponsor]]) {
    if (!isStellarAddress(addr)) throw new Error(`${name} is not a valid Stellar G-address (checksum)`);
  }
  if (winner === sponsor) throw new Error("winner and sponsor must differ");
  if (!Number.isInteger(expiresAtUnix) || expiresAtUnix <= nowUnix) {
    throw new Error("expiresAtUnix must be a future unix timestamp");
  }
  return { amount: amt, asset: parsedAsset, winner, sponsor, expiresAtUnix };
}

/** Batch: lock prizes for many winners in ONE transaction (one
 *  createClaimableBalance operation per winner, same expiry/asset). */
export const MAX_BATCH = 20;
export function validateBatch({ prizes, asset, sponsor, expiresAtUnix, nowUnix }) {
  if (!Array.isArray(prizes) || prizes.length === 0) throw new Error("prizes must be a non-empty list");
  if (prizes.length > MAX_BATCH) throw new Error(`batch exceeds demo cap (${MAX_BATCH} winners)`);
  if (!isStellarAddress(sponsor)) throw new Error("sponsor is not a valid Stellar G-address (checksum)");
  if (!Number.isInteger(expiresAtUnix) || expiresAtUnix <= nowUnix) {
    throw new Error("expiresAtUnix must be a future unix timestamp");
  }
  const parsedAsset = parseAsset(asset);
  const seen = new Set();
  const quests = prizes.map((p, i) => {
    const q = validateQuest({ amount: p.amount ?? p.amountXlm, asset, winner: p.winner, sponsor, expiresAtUnix, nowUnix });
    if (seen.has(q.winner)) throw new Error(`duplicate winner in batch (row ${i + 1})`);
    seen.add(q.winner);
    return q;
  });
  const total = quests.reduce((s, q) => s + Number(q.amount), 0);
  return { quests, asset: parsedAsset, sponsor, expiresAtUnix, total: total.toFixed(7) };
}

/** Claimant predicates for the escrow, expressed for @stellar/stellar-sdk.
 *  This is THE implementation: UI, proof scripts and tests all use it. */
export function claimantSpecs(quest) {
  return [
    { destination: quest.winner, predicate: { beforeAbsoluteTime: String(quest.expiresAtUnix) } },
    { destination: quest.sponsor, predicate: { not: { beforeAbsoluteTime: String(quest.expiresAtUnix) } } },
  ];
}
/** Convert claimantSpecs() to SDK Claimant objects (pass SDK's Claimant). */
export function sdkClaimants(Claimant, quest) {
  return claimantSpecs(quest).map(({ destination, predicate }) => {
    const pred = predicate.not
      ? Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(predicate.not.beforeAbsoluteTime))
      : Claimant.predicateBeforeAbsoluteTime(predicate.beforeAbsoluteTime);
    return new Claimant(destination, pred);
  });
}
/** Convert a parsed asset to an SDK Asset (pass SDK's Asset class). */
export function sdkAsset(Asset, parsed) {
  return !parsed || parsed.native ? Asset.native() : new Asset(parsed.code, parsed.issuer);
}

export function questState({ nowUnix, expiresAtUnix, claimed }) {
  if (claimed) return "claimed";
  return nowUnix < expiresAtUnix ? "claimable-by-winner" : "reclaimable-by-sponsor";
}

// ---------------------------------------------------------------- games
/** Difficulty ramp shared by both quest games. Level is 1-based, clamped
 *  for display; attestation requires an exact level (see below). */
export const LEVELS = [
  { level: 1, starTarget: 12, starTimeSec: 30, spawnMs: 600, speedMin: 120, speedMax: 240, memoryPairs: 6, memoryTimeSec: 75 },
  { level: 2, starTarget: 18, starTimeSec: 30, spawnMs: 470, speedMin: 170, speedMax: 330, memoryPairs: 8, memoryTimeSec: 90 },
  { level: 3, starTarget: 25, starTimeSec: 35, spawnMs: 370, speedMin: 220, speedMax: 430, memoryPairs: 10, memoryTimeSec: 105 },
];
export function levelConfig(level) {
  const n = Math.min(LEVELS.length, Math.max(1, Math.floor(Number(level)) || 1));
  return LEVELS[n - 1];
}
export function isValidLevel(level) {
  return Number.isInteger(level) && level >= 1 && level <= LEVELS.length;
}
/**
 * Plausible maximum score per game/level — the server-side cap that
 * closes the "POST score=99, get a signed win" hole.
 * Star Catch ends the moment the target is reached; a few extra stars can
 * land in the same animation frame, so cap = target + 4. Memory Match
 * score is pairs matched, so cap = pairs on the board, exactly.
 */
export function maxScore(game, level) {
  if (!isValidLevel(level)) return null;
  const cfg = levelConfig(level);
  if (game === "star-catch") return cfg.starTarget + 4;
  if (game === "memory-match") return cfg.memoryPairs;
  return null;
}
export function minWinningScore(game, level) {
  if (!isValidLevel(level)) return null;
  const cfg = levelConfig(level);
  if (game === "star-catch") return cfg.starTarget;
  if (game === "memory-match") return cfg.memoryPairs;
  return null;
}
/** Did this result win, AND is it physically plausible? Attestation gate. */
export function isWinningResult({ game, level, score }) {
  const min = minWinningScore(game, level);
  const max = maxScore(game, level);
  if (min === null || !Number.isInteger(score)) return false;
  return score >= min && score <= max;
}

// ------------------------------------------------------- Horizon records
/**
 * Parse a Horizon claim predicate JSON object.
 * Horizon shapes (verified live on testnet): {unconditional:true} |
 * {abs_before:"<ISO date>", abs_before_epoch:"<unix>"} |
 * {not:{abs_before:..., abs_before_epoch:...}} | {rel_before:"<sec>"} | ...
 */
function absBeforeUnix(p) {
  if (p.abs_before_epoch !== undefined) return Number(p.abs_before_epoch);
  if (p.abs_before === undefined) return null;
  const n = Number(p.abs_before);
  return Number.isFinite(n) ? n : Math.floor(Date.parse(p.abs_before) / 1000);
}
export function parsePredicate(pred) {
  if (!pred || typeof pred !== "object") return { kind: "other" };
  if (pred.unconditional) return { kind: "unconditional" };
  const before = absBeforeUnix(pred);
  if (before !== null && Number.isFinite(before)) return { kind: "before", expiresAtUnix: before };
  if (pred.not) {
    const notBefore = absBeforeUnix(pred.not);
    if (notBefore !== null && Number.isFinite(notBefore)) {
      return { kind: "not-before", expiresAtUnix: notBefore };
    }
  }
  return { kind: "other" };
}

/**
 * Turn one Horizon claimable-balance record into an OrbitLoot quest view.
 * Winner = claimant who may claim *before* expiry; sponsor = claimant who
 * may claim only *after* expiry (falls back to the record's sponsor field).
 * A claimed balance disappears from Horizon, so "claimed" is represented by
 * the record no longer existing — see questState().
 */
export function questFromBalance(record, nowUnix) {
  let winner = null;
  let sponsor = record.sponsor || null;
  let expiresAtUnix = null;
  let unconditional = false;
  for (const c of record.claimants || []) {
    const p = parsePredicate(c.predicate);
    if (p.kind === "before") { winner = c.destination; expiresAtUnix = p.expiresAtUnix; }
    if (p.kind === "not-before") { sponsor = c.destination; expiresAtUnix = p.expiresAtUnix; }
    if (p.kind === "unconditional") unconditional = true;
  }
  let state;
  if (expiresAtUnix !== null) {
    state = questState({ nowUnix, expiresAtUnix, claimed: false });
  } else if (unconditional) {
    state = "claimable";
  } else {
    state = "unknown";
  }
  return {
    id: record.id,
    amount: record.amount,
    asset: record.asset === "native" ? "XLM" : record.asset,
    sponsor,
    winner,
    expiresAtUnix,
    state,
    secondsLeft: expiresAtUnix === null ? null : expiresAtUnix - nowUnix,
  };
}

/** Sponsor view: from Horizon records (claimant=sponsor query), keep only
 *  quests this address actually sponsored, soonest expiry first. */
export function sponsorQuests(records, sponsor, nowUnix) {
  if (!isStellarAddress(sponsor)) throw new Error("sponsor is not a valid Stellar G-address (checksum)");
  return (records || [])
    .map((r) => questFromBalance(r, nowUnix))
    .filter((q) => q.sponsor === sponsor)
    .sort((a, b) => (a.expiresAtUnix ?? Infinity) - (b.expiresAtUnix ?? Infinity));
}

export function formatCountdown(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.abs(Math.floor(seconds));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60), sec = s % 60;
  const body = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${sec}s` : `${sec}s`;
  return seconds < 0 ? `${body} ago` : body;
}

// ------------------------------------------------------- Quest Explorer
// Public, read-only browsing of a sponsor's open quests, straight from
// Horizon claimable_balances (sponsor filter). No database, no mock data:
// every row is a live on-chain balance. Claimed balances no longer exist
// on Horizon, so they simply stop appearing here (looking one up by id
// returns 404 = "claimed / gone").

/** Live demo quest (locked 13 Dec 2026, winner-claimable until 15 Jan
 *  2027). The Explorer's one-click demo resolves this balance's sponsor
 *  via Horizon, then lists that sponsor's quests — nothing hard-coded
 *  beyond the public balance id itself. */
export const DEMO_BALANCE_ID =
  "00000000c55191fb6b6adc44a6edb38764e466c9be1839ce76a1d143d187d17aa54b3dea";

export const EXPLORER_PAGE_SIZE = 50;
export const EXPLORER_MAX_PAGES = 10; // hard cap: 500 quests per browse

/** Horizon URL for a sponsor's claimable balances.
 *  Verified live on testnet Horizon: `sponsor=` filters by the account
 *  that created (sponsors) the balance, `limit`/`order`/`cursor` page
 *  through results, and `_links.next.href` carries the next cursor. */
export function horizonSponsorUrl(horizonBase, sponsor, { limit = EXPLORER_PAGE_SIZE, cursor } = {}) {
  if (!isStellarAddress(sponsor)) throw new Error("sponsor is not a valid Stellar G-address (checksum)");
  const base = String(horizonBase).replace(/\/+$/, "");
  const params = new URLSearchParams({ sponsor, limit: String(limit), order: "desc" });
  if (cursor) params.set("cursor", cursor);
  return `${base}/claimable_balances?${params}`;
}

/** Next page URL from a Horizon page, or null when done. Horizon always
 *  emits a `next` link, so a short/empty page is the real end signal.
 *  The href must stay on the same Horizon origin + endpoint — never
 *  follow a link Horizon didn't mint for this query. */
export function nextExplorerUrl(page, horizonBase, pageSize = EXPLORER_PAGE_SIZE) {
  const records = page?._embedded?.records;
  if (!Array.isArray(records) || records.length < pageSize) return null;
  const href = page?._links?.next?.href;
  const base = String(horizonBase).replace(/\/+$/, "");
  if (typeof href !== "string" || !href.startsWith(`${base}/claimable_balances?`)) return null;
  return href;
}

/** "GCVVPDB7…IN7PR" — display form; full value stays in links/titles. */
export function shortenAddress(addr) {
  if (typeof addr !== "string" || addr.length <= 12) return addr ?? "—";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}
export function shortenBalanceId(id) {
  if (typeof id !== "string" || id.length <= 18) return id ?? "—";
  return `${id.slice(0, 10)}…${id.slice(-6)}`;
}

/** Human expiry: "expires in 12d 4h" / "expired 2d 0h ago" / "no expiry". */
export function expiryLabel(secondsLeft) {
  if (secondsLeft === null || secondsLeft === undefined || !Number.isFinite(secondsLeft)) {
    return "no expiry";
  }
  return secondsLeft >= 0
    ? `expires in ${formatCountdown(secondsLeft)}`
    : `expired ${formatCountdown(secondsLeft)}`;
}

const EXPLORER_STATUS = {
  "claimable-by-winner": "🟢 Claimable by winner",
  "claimable": "🟢 Claimable",
  "reclaimable-by-sponsor": "🟠 Expired — sponsor can reclaim",
  "claimed": "⚪ Claimed / gone",
  "unknown": "⚪ Unknown predicate",
};
export function explorerStatusLabel(state) {
  return EXPLORER_STATUS[state] ?? EXPLORER_STATUS.unknown;
}

/** Split a Horizon asset string: "native" -> XLM; "USD:G…" -> issued. */
export function explorerAsset(asset) {
  if (!asset || asset === "native" || asset === "XLM") {
    return { code: "XLM", issuer: null, label: "XLM" };
  }
  const [code, issuer] = String(asset).split(":");
  return { code, issuer: issuer || null,
    label: issuer ? `${code}:${shortenAddress(issuer)}` : code };
}

/**
 * Horizon records -> Explorer rows, soonest expiry first (no-expiry
 * quests last). Reuses questFromBalance, so status semantics are the
 * exact same predicate logic as the lookup panel — no second copy.
 */
export function explorerRows(records, nowUnix) {
  return (records || [])
    .map((r) => {
      const q = questFromBalance(r, nowUnix);
      const asset = explorerAsset(r.asset);
      return {
        ...q,
        assetCode: asset.code,
        assetIssuer: asset.issuer,
        assetLabel: asset.label,
        statusLabel: explorerStatusLabel(q.state),
        expiryLabel: expiryLabel(q.secondsLeft),
        winnerShort: q.winner ? shortenAddress(q.winner) : "—",
        sponsorShort: q.sponsor ? shortenAddress(q.sponsor) : "—",
        idShort: shortenBalanceId(q.id),
      };
    })
    .sort((a, b) =>
      (a.expiresAtUnix ?? Infinity) - (b.expiresAtUnix ?? Infinity) ||
      String(a.id).localeCompare(String(b.id)));
}

/** Filter: "all" | "claimable" (winner can claim now, incl.
 *  unconditional) | "expired" (sponsor can reclaim). Unknown filters
 *  behave as "all" rather than hiding quests. */
export function filterExplorerRows(rows, filter) {
  const list = rows || [];
  if (filter === "claimable") {
    return list.filter((r) => r.state === "claimable-by-winner" || r.state === "claimable");
  }
  if (filter === "expired") return list.filter((r) => r.state === "reclaimable-by-sponsor");
  return [...list];
}

// Exact decimal sums in stroops (7dp) — floats would drift on totals.
function amountToStroops(amount) {
  const [whole, frac = ""] = String(amount).split(".");
  const sign = whole.startsWith("-") ? -1n : 1n;
  const digits = whole.replace("-", "") || "0";
  return sign * (BigInt(digits) * 10_000_000n + BigInt((frac + "0000000").slice(0, 7)));
}
function stroopsToAmount(stroops) {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const whole = abs / 10_000_000n;
  const frac = String(abs % 10_000_000n).padStart(7, "0").replace(/0+$/, "");
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

/** Stats strip: open count, claimable/expired split, expiring within
 *  7 days (still claimable, expiry in (now, now+7d]), and total locked
 *  grouped by asset (XLM first, then issued assets by code). */
export function explorerStats(rows, nowUnix) {
  const list = rows || [];
  const byAsset = new Map();
  let claimableNow = 0, expired = 0, expiringWithin7d = 0;
  for (const r of list) {
    if (r.state === "claimable-by-winner" || r.state === "claimable") claimableNow++;
    if (r.state === "reclaimable-by-sponsor") expired++;
    if (r.expiresAtUnix !== null && r.expiresAtUnix > nowUnix &&
        r.expiresAtUnix <= nowUnix + 7 * 86400) expiringWithin7d++;
    const key = r.asset; // "XLM" or "CODE:ISSUER" — issuer-distinct assets never merge
    const entry = byAsset.get(key) || { asset: key, label: r.assetLabel ?? key, stroops: 0n };
    entry.stroops += amountToStroops(r.amount);
    byAsset.set(key, entry);
  }
  const totalLocked = [...byAsset.values()]
    .map(({ asset, label, stroops }) => ({ asset, label, amount: stroopsToAmount(stroops) }))
    .sort((a, b) => (a.asset === "XLM" ? -1 : b.asset === "XLM" ? 1
      : a.label.localeCompare(b.label)));
  return { open: list.length, claimableNow, expired, expiringWithin7d, totalLocked };
}

// ---------------------------------------------------------- Quest Board
// Curated multi-sponsor board (v0.7). Horizon can filter claimable
// balances by sponsor or claimant, but has NO global "all open quests"
// list — so a board can only aggregate sponsors it knows about. This
// registry is that known set, disclosed as curated in the UI/README:
// every row is still read live from Horizon per sponsor, nothing is
// mocked, and any sponsor not listed here is browsable in the Explorer
// by pasting their address. Add a sponsor by adding one entry below
// (real G-address + label; no placeholders).
export const DEMO_SPONSOR =
  "GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR";
export const CURATED_SPONSORS = [
  { address: DEMO_SPONSOR, label: "OrbitLoot demo quests",
    note: "Seeded demo quests on Stellar testnet (no real funds)" },
];
export const MAX_CURATED_SPONSORS = 12; // one Horizon query chain each

/** Validate + normalise a curated sponsor registry: checksum-valid
 *  addresses only, de-duplicated (first label wins), labels trimmed
 *  with a shortened-address fallback, hard cap. Throws on bad entries
 *  so a typo'd registry fails loudly in tests, not silently in the UI. */
export function curatedSponsors(list = CURATED_SPONSORS) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("curated sponsor registry must be a non-empty list");
  }
  if (list.length > MAX_CURATED_SPONSORS) {
    throw new Error(`curated sponsor registry exceeds cap (${MAX_CURATED_SPONSORS})`);
  }
  const seen = new Set(), out = [];
  for (const entry of list) {
    const address = typeof entry === "string" ? entry : entry?.address;
    if (!isStellarAddress(address)) {
      throw new Error(`curated sponsor is not a valid Stellar G-address (checksum): ${address}`);
    }
    if (seen.has(address)) continue;
    seen.add(address);
    const label = typeof entry?.label === "string" && entry.label.trim()
      ? entry.label.trim().slice(0, 60) : shortenAddress(address);
    out.push({ address, label,
      note: typeof entry?.note === "string" ? entry.note.trim().slice(0, 160) : "" });
  }
  return out;
}

/**
 * Merge per-sponsor Explorer rows into one board: annotate each row
 * with the sponsor it was listed under (boardSponsor + sponsorLabel —
 * a balance's reclaim claimant can differ from its sponsor, so the
 * listing sponsor is kept explicitly), de-duplicate by balance id
 * (same quest under two registry entries shows once), soonest expiry
 * first, no-expiry last. Pure: callers do the Horizon fetches.
 */
export function mergeBoardRows(groups) {
  const seen = new Set(), rows = [];
  for (const group of groups || []) {
    for (const row of group?.rows || []) {
      if (!row?.id || seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push({ ...row, boardSponsor: group.sponsor,
        sponsorLabel: group.label || shortenAddress(group.sponsor) });
    }
  }
  return rows.sort((a, b) =>
    (a.expiresAtUnix ?? Infinity) - (b.expiresAtUnix ?? Infinity) ||
    String(a.id).localeCompare(String(b.id)));
}

/** Board stats: Explorer stats (open / claimable / expired / expiring
 *  ≤7d / total locked per asset) plus the sponsor count aggregated. */
export function boardStats(rows, nowUnix, sponsorCount) {
  const list = rows || [];
  const sponsors = sponsorCount ??
    new Set(list.map((r) => r.boardSponsor || r.sponsor).filter(Boolean)).size;
  return { ...explorerStats(list, nowUnix), sponsors };
}

// ------------------------------------------------------------ deep links
/** Shareable claim link: ?balance=<id> auto-loads that quest;
 *  ?sponsor=<G…> auto-loads the sponsor's quest list. Invalid values are
 *  dropped (null), never trusted. */
export function parseDeepLink(search) {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const balance = params.get("balance");
  const sponsor = params.get("sponsor");
  return {
    balanceId: isBalanceId(balance) ? balance.toLowerCase() : null,
    sponsor: isStellarAddress(sponsor) ? sponsor : null,
  };
}
export function claimLink(base, balanceId) {
  if (!isBalanceId(balanceId)) throw new Error("balanceId must be a 72-hex claimable-balance id");
  const url = new URL(base);
  url.searchParams.set("balance", balanceId.toLowerCase());
  return url.toString();
}

// ------------------------------------------------------------ attestation
// The game runs in the browser, so a score alone proves nothing. The
// server signs a win attestation ONLY for a plausible winning score
// (min..max per game/level — score=99 is refused), bound to the winner
// address and, when provided, to a specific lock intent / balance id.
// Each attestation carries a one-time nonce: the lock flow must verify
// AND consume it (server-side registry in src/attest.js), so the same
// signed win cannot be replayed for a second lock. Attestations expire
// after ATTESTATION_TTL_SEC. This still does NOT make browser gameplay
// cheat-proof: a determined player can automate inputs to reach a
// plausible score. It stops forged/impossible/replayed win records.
// Production quests with meaningful prizes should validate gameplay
// server-side (authoritative game state) before attesting.
export const ATTESTATION_TTL_SEC = 900; // 15 minutes
const BIND_RE = /^[A-Za-z0-9:_-]{1,80}$/;

export function attestationPayload({ game, level, score, winner, issuedAtUnix, nonce, bind }) {
  if (!isStellarAddress(winner)) throw new Error("winner is not a valid Stellar G-address (checksum)");
  if (!isValidLevel(level)) throw new Error(`level must be 1..${LEVELS.length}`);
  const min = minWinningScore(game, level);
  const max = maxScore(game, level);
  if (min === null) throw new Error(`unknown game ${game}`);
  if (!Number.isInteger(score) || score < min) {
    throw new Error(`score ${score} does not win ${game} level ${level} (needs ${min}..${max})`);
  }
  if (score > max) {
    throw new Error(`score ${score} exceeds plausible maximum ${max} for ${game} level ${level}`);
  }
  if (!Number.isInteger(issuedAtUnix) || issuedAtUnix <= 0) throw new Error("issuedAtUnix required");
  if (!nonce || typeof nonce !== "string" || !BIND_RE.test(nonce)) throw new Error("nonce required");
  const bindValue = bind === undefined || bind === null || bind === "" ? "none" : String(bind);
  if (!BIND_RE.test(bindValue)) throw new Error("bind must be a lock/balance id (alphanumeric, :_- , max 80)");
  // Canonical, field-ordered string — exactly what gets signed.
  return [
    "orbitloot-win-v2",
    `game=${game}`,
    `level=${level}`,
    `score=${score}`,
    `winner=${winner}`,
    `issuedAt=${issuedAtUnix}`,
    `nonce=${nonce}`,
    `bind=${bindValue}`,
  ].join("\n");
}

/** Parse + structurally validate a payload. Returns fields or null.
 *  Re-checks score plausibility, so even a validly-signed impossible
 *  score (e.g. from an old/buggy signer) is rejected at verify time. */
export function parseAttestationPayload(payload) {
  if (typeof payload !== "string") return null;
  const lines = payload.split("\n");
  if (lines[0] !== "orbitloot-win-v2" || lines.length !== 8) return null;
  const f = {};
  for (const line of lines.slice(1)) {
    const i = line.indexOf("=");
    if (i < 1) return null;
    f[line.slice(0, i)] = line.slice(i + 1);
  }
  const level = Number(f.level), score = Number(f.score), issuedAtUnix = Number(f.issuedAt);
  if (!isStellarAddress(f.winner)) return null;
  if (!isWinningResult({ game: f.game, level, score })) return null;
  if (!Number.isInteger(issuedAtUnix) || issuedAtUnix <= 0) return null;
  if (!BIND_RE.test(f.nonce || "") || !BIND_RE.test(f.bind || "")) return null;
  // Round-trip: payload must be exactly canonical, no smuggled fields.
  try {
    const rebuilt = attestationPayload({
      game: f.game, level, score, winner: f.winner, issuedAtUnix,
      nonce: f.nonce, bind: f.bind === "none" ? undefined : f.bind,
    });
    if (rebuilt !== payload) return null;
  } catch { return null; }
  return { game: f.game, level, score, winner: f.winner, issuedAtUnix, nonce: f.nonce, bind: f.bind };
}

export function attestationFresh(fields, nowUnix, ttlSec = ATTESTATION_TTL_SEC) {
  if (!fields) return false;
  const age = nowUnix - fields.issuedAtUnix;
  return age >= -60 && age <= ttlSec; // 60s clock-skew allowance
}
