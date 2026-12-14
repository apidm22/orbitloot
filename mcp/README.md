# OrbitLoot MCP server

A zero-dependency [Model Context Protocol](https://modelcontextprotocol.io)
server that exposes OrbitLoot quest escrow to AI agents over **stdio**
(newline-delimited JSON-RPC 2.0, hand-rolled framing — no MCP SDK, no new
packages). Stellar **testnet only**; no real funds, no secrets.

The rule is the same as the HTTP API and the bots: **agents prepare,
sponsors sign.** `orbitloot_prepare_quest` returns an *unsigned*
transaction; the sponsor signs it in Freighter (or Stellar Lab). This
server never holds or asks for a secret key, so an agent can run a
community quest end-to-end without ever being able to spend the
sponsor's funds.

## Run it

```bash
npm install        # only needed for prepare/verify (existing stellar-sdk);
                   # the read tools work with plain Node >= 20
npm run mcp        # = node mcp/server.mjs  (stdio; logs go to stderr)
```

## Connect a client

Claude Code:

```bash
claude mcp add orbitloot -- node /absolute/path/to/orbitloot/mcp/server.mjs
```

Generic MCP stdio config (Claude Desktop / other clients using the
`mcpServers` JSON shape):

```json
{
  "mcpServers": {
    "orbitloot": {
      "command": "node",
      "args": ["/absolute/path/to/orbitloot/mcp/server.mjs"]
    }
  }
}
```

Then ask the agent things like: *"List the OrbitLoot demo quests"*,
*"Prepare a 5 XLM quest from sponsor G… for winner G…, claimable for
7 days, and give me the XDR to sign"*, or *"What's on the quest board?"*

## Tools

| Tool | Arguments | What it does |
|---|---|---|
| `orbitloot_list_quests` | `{sponsor, filter?}` | A sponsor's open quests, live from Horizon testnet claimable balances (soonest expiry first, status, claim links, locked totals). `filter`: `all` \| `claimable` \| `expired`. |
| `orbitloot_get_quest` | `{balanceId}` | One quest by 72-hex claimable-balance id. `found:false, state:"claimed"` means the balance no longer exists on Horizon — claimed/reclaimed, which is itself the on-chain proof. |
| `orbitloot_demo_quests` | `{}` | The seeded live demo quests from the demo sponsor (`GCVVPDB7…IN7PR`), same shape as `list_quests`. |
| `orbitloot_quest_board` | `{filter?}` | Open quests aggregated across the curated sponsor registry (see below), merged soonest-expiry first, with stats and per-sponsor errors reported. |
| `orbitloot_prepare_quest` | `{sponsor, winner, amount, asset?, expiryDays?}` | Validate + build an **unsigned** testnet lock transaction (winner claims before expiry, sponsor reclaims only after). Returns `unsignedXdr`, a human `summary`, and links. Also accepts `expiresInMinutes` / `expiresAtUnix` instead of `expiryDays`, and `asset: "CODE:ISSUER"` for an issued asset. |
| `orbitloot_verify_attestation` | `{attestation, expectedAttester?, expectedWinner?, expectedBind?}` | Verify a server-signed win attestation (structure + plausible score, signature, 15-min freshness). Fail-closed — see below. |

Example session (what the client sends/receives on stdio):

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"my-agent","version":"1.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"orbitloot_demo_quests","arguments":{}}}
```

Tool results carry both a text block (pretty JSON) and
`structuredContent`. Tool-execution failures (bad checksum, unfunded
sponsor, Horizon down) come back as MCP `isError` results with a plain
message the agent can act on.

## Honest limits

- **Prepare ≠ lock.** Nothing is on-chain until the sponsor signs and
  submits the XDR (within 15 minutes; the transaction times out after
  that). The claim link (`?balance=<id>`) can only exist after the lock
  lands, because the balance id is minted by that transaction — call
  `orbitloot_list_quests` afterwards to get it. Prepare returns the
  sponsor-board link plus the claim-link template instead.
- **The quest board is curated.** Horizon can filter claimable balances
  by sponsor or claimant, but has no global "all open quests" list, so
  the board aggregates a disclosed registry in `src/quest.js`
  (`CURATED_SPONSORS`, currently the demo sponsor). Every row is read
  live from Horizon; any other sponsor is reachable via
  `orbitloot_list_quests`.
- **Attestation verification is fail-closed and check-only.**
  `valid:true` requires the attester key to be pinned — pass
  `expectedAttester` (from the issuing server's `GET /api/health`) or
  start this server with `ORBITLOOT_ATTESTER=G…`. An unpinned
  attestation reports `signatureValid` separately and is not trusted.
  Verification here does **not** consume the one-time nonce: before
  locking, the lock flow must call the issuing server's
  `POST /api/verify` with `consume:true` (its nonce registry is the
  replay protection).
- **stdio only.** There is no hosted/HTTP MCP endpoint; the client
  spawns this process locally. Protocol surface is tools-only
  (`initialize`, `ping`, `tools/list`, `tools/call`; protocol versions
  `2025-06-18`, `2025-03-26`, `2024-11-05`).

## Environment (all optional)

| Variable | Meaning |
|---|---|
| `ORBITLOOT_HORIZON` | Horizon base URL override (must be a **testnet** Horizon — quest XDR is testnet-passphrase by construction; mainly for tests/stubs) |
| `ORBITLOOT_BASE_URL` | App base URL used for claim/board deep links (default: the public demo) |
| `ORBITLOOT_ATTESTER` | Pin the win-attester G-address for `orbitloot_verify_attestation` |

No environment variable holds a secret; there is nothing to leak.

## Tests

`npm test` covers the protocol handler, every tool against a stub
Horizon (deterministic, offline), and a spawned-stdio smoke test
against a local stub Horizon. The live run against the real demo
sponsor is a manual smoke (see the main README status box).
