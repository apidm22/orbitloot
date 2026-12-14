// OrbitLoot MCP tools (v0.7): the agent-native surface for community
// quests. An MCP client (Claude Code, or any agent runtime speaking
// MCP over stdio) can list a sponsor's open quests, inspect one quest,
// aggregate the curated Quest Board, prepare an UNSIGNED quest-lock
// transaction for the sponsor to sign, and verify a win attestation.
//
// Same rule as the HTTP API and the bots: agents prepare, sponsors
// sign. No tool here holds or asks for a secret key; prepare returns
// unsigned testnet XDR only. All quest/predicate logic is the shared
// src/quest.js implementation — nothing is re-implemented here.
//
// Zero new dependencies: this file + mcp/server.mjs are plain Node.
// The read tools need only fetch (Node >= 20); prepare/verify lazily
// import the existing @stellar/stellar-sdk-backed modules, so the
// server still starts and serves reads before `npm install`.
import {
  isStellarAddress, isBalanceId, explorerRows, filterExplorerRows,
  explorerStats, parseAttestationPayload, attestationFresh,
  DEMO_SPONSOR, curatedSponsors, mergeBoardRows, boardStats,
} from "../src/quest.js";
import {
  VERSION, NETWORK, DEFAULT_APP_BASE, apiQuestView, sponsorBoardLink,
} from "../src/agent.js";
import {
  normalizeHorizonBase, fetchSponsorQuests, fetchQuestRecord,
  loadAccountSequence,
} from "../src/horizon.js";

export { VERSION, NETWORK, DEMO_SPONSOR };

const ADDRESS_SCHEMA = {
  type: "string", pattern: "^G[A-Z2-7]{55}$",
  description: "Stellar G-address (StrKey checksum is validated server-side)",
};
const BALANCE_ID_SCHEMA = {
  type: "string", pattern: "^[0-9a-fA-F]{72}$",
  description: "72-hex claimable-balance id",
};

/** MCP tool definitions (name / description / JSON-Schema input).
 *  Descriptions carry the safety contract so an agent reading only
 *  tools/list still learns: testnet, unsigned, sponsor signs. */
export const TOOLS = [
  {
    name: "orbitloot_list_quests",
    description:
      "List a sponsor's open OrbitLoot quests on Stellar testnet, read live from " +
      "Horizon claimable balances (winner may claim before expiry; sponsor may " +
      "reclaim only after). Returns quests soonest-expiry first with status, " +
      "claim links and locked totals. Read-only; no keys involved.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["sponsor"],
      properties: {
        sponsor: ADDRESS_SCHEMA,
        filter: { type: "string", enum: ["all", "claimable", "expired"], default: "all",
          description: "claimable = winner can claim now; expired = sponsor can reclaim" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "orbitloot_get_quest",
    description:
      "Inspect one quest by claimable-balance id, live from Horizon testnet. " +
      "A claimed/reclaimed balance no longer exists on Horizon, so " +
      "found:false / state:\"claimed\" is itself the on-chain proof the prize " +
      "was paid or reclaimed. Read-only.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["balanceId"],
      properties: { balanceId: BALANCE_ID_SCHEMA },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "orbitloot_demo_quests",
    description:
      "List the live OrbitLoot demo quests (seeded on Stellar testnet, no real " +
      "funds) from the demo sponsor. Same shape as orbitloot_list_quests. " +
      "Use this to see real open quests without knowing a sponsor address.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "orbitloot_quest_board",
    description:
      "Aggregate open quests across OrbitLoot's curated sponsor registry " +
      "(Horizon has no global claimable-balance list, so the board is curated " +
      "and disclosed as such; each sponsor is queried live and results are " +
      "merged soonest-expiry first, with per-sponsor failures reported, not " +
      "hidden). Read-only.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        filter: { type: "string", enum: ["all", "claimable", "expired"], default: "all" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "orbitloot_prepare_quest",
    description:
      "Prepare an UNSIGNED Stellar testnet transaction that locks a quest prize " +
      "as a time-locked claimable balance (winner claims before expiry, sponsor " +
      "reclaims only after). Returns unsigned XDR + a human summary + links. " +
      "The sponsor must sign it themselves (Freighter / Stellar Lab) within " +
      "15 minutes — this server never holds sponsor keys and cannot spend " +
      "funds. The claim link (?balance=<id>) exists only after the lock lands; " +
      "use orbitloot_list_quests afterwards to get it. Testnet only.",
    inputSchema: {
      type: "object", additionalProperties: false,
      required: ["sponsor", "winner", "amount"],
      properties: {
        sponsor: ADDRESS_SCHEMA,
        winner: { ...ADDRESS_SCHEMA, description: "Winner G-address (must differ from sponsor)" },
        amount: { anyOf: [{ type: "string" }, { type: "number" }],
          description: "Prize amount, e.g. \"5\" (demo cap 10000, 7-decimal precision)" },
        asset: { type: "string", default: "XLM",
          description: "\"XLM\" (native) or \"CODE:ISSUER\" for an issued asset" },
        expiryDays: { type: "number", default: 7,
          description: "Claim window in days (default 7, max 365). Give only one of expiryDays / expiresInMinutes / expiresAtUnix" },
        expiresInMinutes: { type: "number", description: "Claim window in minutes (alternative to expiryDays)" },
        expiresAtUnix: { type: "integer", description: "Absolute expiry, unix seconds (alternative to expiryDays)" },
        baseUrl: { type: "string",
          description: "App base URL for deep links (default: the public demo)" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "orbitloot_verify_attestation",
    description:
      "Verify an OrbitLoot server-signed win attestation {payload, signature, " +
      "attester}: canonical payload structure + plausible score, ed25519 " +
      "signature, 15-minute freshness, and optional winner/bind expectations. " +
      "Fail-closed: valid is true only when the attester key is pinned — pass " +
      "expectedAttester (from GET /api/health of the issuing server) or start " +
      "this server with ORBITLOOT_ATTESTER set; an unpinned attestation reports " +
      "signatureValid separately and is NOT trusted. This check does not " +
      "consume the one-time nonce — the lock flow must still call the issuing " +
      "server's POST /api/verify with consume:true before signing a lock.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["attestation"],
      properties: {
        attestation: {
          type: "object", additionalProperties: false,
          required: ["payload", "signature", "attester"],
          properties: {
            payload: { type: "string", description: "Canonical orbitloot-win-v2 payload" },
            signature: { type: "string", description: "Base64 ed25519 signature over the payload" },
            attester: ADDRESS_SCHEMA,
          },
        },
        expectedAttester: { ...ADDRESS_SCHEMA,
          description: "Pin the issuing server's attester key (required for valid:true unless ORBITLOOT_ATTESTER is set)" },
        expectedWinner: ADDRESS_SCHEMA,
        expectedBind: { type: "string", description: "Expected lock/balance binding id" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

function requireObjectArgs(args, tool) {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new Error(`${tool} arguments must be a JSON object`);
  }
  return args;
}
function requireSponsor(args) {
  const sponsor = typeof args.sponsor === "string" ? args.sponsor.trim() : args.sponsor;
  if (!isStellarAddress(sponsor)) {
    throw new Error("sponsor must be a valid Stellar G-address (checksum)");
  }
  return sponsor;
}
function requireFilter(args) {
  const filter = args.filter ?? "all";
  if (!["all", "claimable", "expired"].includes(filter)) {
    throw new Error("filter must be all | claimable | expired");
  }
  return filter;
}

/**
 * Build the tool-call handler. Dependencies are injectable for tests
 * (stub fetch / fixed clock / stub prepare+verify); defaults are the
 * real Horizon testnet + shared logic. `callTool(name, args)` resolves
 * to a plain JSON-able result object and throws Error with an
 * agent-facing message on bad input / upstream failure — the protocol
 * layer (server.mjs) turns throws into MCP isError results.
 */
export function createToolCaller({
  fetchFn, horizon, baseUrl = DEFAULT_APP_BASE, nowUnix,
  sponsors, expectedAttester, prepareQuestFn, verifySignatureFn,
} = {}) {
  const horizonBase = normalizeHorizonBase(horizon);
  const now = () => (typeof nowUnix === "function" ? nowUnix()
    : nowUnix ?? Math.floor(Date.now() / 1000));

  async function listQuests(sponsor, filter) {
    const { rows, truncated, nowUnix: at } = await fetchSponsorQuests(
      sponsor, { fetchFn, horizon: horizonBase, nowUnix: now() });
    return {
      ok: true, network: NETWORK, sponsor, filter, truncated,
      boardLink: sponsorBoardLink(baseUrl, sponsor),
      stats: explorerStats(rows, at),
      quests: filterExplorerRows(rows, filter).map((r) => apiQuestView(r, baseUrl)),
    };
  }

  const handlers = {
    async orbitloot_list_quests(rawArgs) {
      const args = requireObjectArgs(rawArgs, "orbitloot_list_quests");
      return listQuests(requireSponsor(args), requireFilter(args));
    },

    async orbitloot_demo_quests(rawArgs) {
      requireObjectArgs(rawArgs, "orbitloot_demo_quests");
      const result = await listQuests(DEMO_SPONSOR, "all");
      return { ...result, demo: true,
        note: "Seeded demo quests on Stellar testnet — testnet XLM has no value." };
    },

    async orbitloot_get_quest(rawArgs) {
      const args = requireObjectArgs(rawArgs, "orbitloot_get_quest");
      const balanceId = typeof args.balanceId === "string"
        ? args.balanceId.trim().toLowerCase() : args.balanceId;
      if (!isBalanceId(balanceId)) {
        throw new Error("balanceId must be a 72-hex claimable-balance id");
      }
      const record = await fetchQuestRecord(balanceId, { fetchFn, horizon: horizonBase });
      if (record === null) {
        return { ok: true, network: NETWORK, balanceId, found: false, state: "claimed",
          note: "claimed / gone — balance no longer exists on Horizon " +
            "(claimed, reclaimed, or never existed)" };
      }
      const [row] = explorerRows([record], now());
      return { ok: true, network: NETWORK, balanceId, found: true,
        quest: apiQuestView(row, baseUrl) };
    },

    async orbitloot_quest_board(rawArgs) {
      const args = requireObjectArgs(rawArgs, "orbitloot_quest_board");
      const filter = requireFilter(args);
      const registry = curatedSponsors(sponsors);
      const at = now();
      // Per-sponsor failure isolation: one sponsor/Horizon hiccup must
      // not blank the whole board — failures are reported in `errors`.
      const settled = await Promise.allSettled(registry.map(async (entry) => {
        const { rows, truncated } = await fetchSponsorQuests(
          entry.address, { fetchFn, horizon: horizonBase, nowUnix: at });
        return { sponsor: entry.address, label: entry.label, rows, truncated };
      }));
      const groups = [], errors = [];
      settled.forEach((outcome, i) => {
        if (outcome.status === "fulfilled") groups.push(outcome.value);
        else errors.push({ sponsor: registry[i].address, label: registry[i].label,
          error: outcome.reason?.message || String(outcome.reason) });
      });
      if (groups.length === 0) {
        throw new Error(`quest board unavailable — every curated sponsor lookup failed: ` +
          errors.map((e) => `${e.label}: ${e.error}`).join("; "));
      }
      const rows = mergeBoardRows(groups);
      return {
        ok: true, network: NETWORK, curated: true, filter,
        disclosure: "Curated board: Horizon has no global claimable-balance list, " +
          "so this aggregates a disclosed sponsor registry, each queried live. " +
          "Any other sponsor is browsable via orbitloot_list_quests.",
        sponsors: registry.map((entry) => ({
          ...entry, boardLink: sponsorBoardLink(baseUrl, entry.address),
          openQuests: groups.find((g) => g.sponsor === entry.address)?.rows.length ?? null,
        })),
        truncated: groups.some((g) => g.truncated),
        errors,
        stats: boardStats(rows, at, registry.length),
        quests: filterExplorerRows(rows, filter).map((r) => apiQuestView(r, baseUrl)),
      };
    },

    async orbitloot_prepare_quest(rawArgs) {
      const args = requireObjectArgs(rawArgs, "orbitloot_prepare_quest");
      let prepare = prepareQuestFn;
      if (!prepare) {
        try {
          ({ prepareQuest: prepare } = await import("../src/prepare.js"));
        } catch {
          throw new Error("prepare unavailable — run `npm install` in the OrbitLoot repo first");
        }
      }
      // Validation (checksum, caps, winner != sponsor, expiry window)
      // is normalizePrepareRequest inside prepareQuest — shared with
      // the HTTP API and bots, not duplicated here.
      return prepare(
        { ...args, baseUrl: args.baseUrl ?? baseUrl },
        { loadSequence: (sponsor) =>
            loadAccountSequence(sponsor, { fetchFn, horizon: horizonBase }),
          nowUnix: now() });
    },

    async orbitloot_verify_attestation(rawArgs) {
      const args = requireObjectArgs(rawArgs, "orbitloot_verify_attestation");
      // Primary shape {attestation:{payload,signature,attester}}; a
      // flat {payload,signature,attester} is accepted too — agents
      // paste what /api/attest returned either way.
      const att = args.attestation && typeof args.attestation === "object"
        ? args.attestation : args;
      const { payload, signature, attester } = att;
      if (typeof payload !== "string" || typeof signature !== "string" ||
          !isStellarAddress(attester)) {
        throw new Error(
          "attestation must be {payload, signature, attester} with a valid attester G-address");
      }
      const pinned = args.expectedAttester ?? expectedAttester ?? null;
      if (pinned !== null && !isStellarAddress(pinned)) {
        throw new Error("expectedAttester must be a valid Stellar G-address (checksum)");
      }
      if (args.expectedWinner !== undefined && !isStellarAddress(args.expectedWinner)) {
        throw new Error("expectedWinner must be a valid Stellar G-address (checksum)");
      }
      const fields = parseAttestationPayload(payload);
      let signatureValid = false;
      if (fields) {
        let verify = verifySignatureFn;
        if (!verify) {
          try {
            ({ verifyWinAttestation: verify } = await import("../src/attest.js"));
          } catch {
            throw new Error("verification unavailable — run `npm install` in the OrbitLoot repo first");
          }
        }
        signatureValid = Boolean(verify({ payload, signature, attester }));
      }
      const fresh = fields ? attestationFresh(fields, now()) : false;
      const attesterPinned = pinned !== null && attester === pinned;
      const checks = {
        payloadWellFormed: Boolean(fields),
        signatureValid,
        fresh,
        attesterPinned,
        winnerMatches: args.expectedWinner === undefined
          ? null : Boolean(fields && fields.winner === args.expectedWinner),
        bindMatches: args.expectedBind === undefined
          ? null : Boolean(fields && fields.bind === String(args.expectedBind)),
      };
      const valid = checks.payloadWellFormed && signatureValid && fresh &&
        attesterPinned && checks.winnerMatches !== false && checks.bindMatches !== false;
      const reason = valid ? null
        : !fields ? "malformed or implausible attestation payload"
        : !signatureValid ? "bad signature"
        : !fresh ? "attestation expired (15-minute TTL)"
        : pinned === null
          ? "attester not pinned — pass expectedAttester (from the issuing server's /api/health) or set ORBITLOOT_ATTESTER; signature alone does not establish trust"
          : !attesterPinned ? "unknown attester (does not match the pinned key)"
        : checks.winnerMatches === false ? "winner mismatch"
        : "lock binding mismatch";
      return {
        ok: true, network: NETWORK, valid, reason, checks,
        attester, fields,
        nonceConsumed: false,
        note: "Check only: the one-time nonce is NOT consumed here. Before locking, " +
          "the lock flow must call the issuing server's POST /api/verify with " +
          "consume:true (its nonce registry is the replay protection).",
      };
    },
  };

  return async function callTool(name, args) {
    const handler = handlers[name];
    if (!handler) {
      throw new Error(`unknown tool ${name} — available: ${TOOL_NAMES.join(", ")}`);
    }
    return handler(args);
  };
}
