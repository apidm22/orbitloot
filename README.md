# OrbitLoot — quest rewards locked on Stellar

**Who it's for:** Discord/Telegram communities, indie game devs, and event organisers who
run small prize quests and currently pay winners by trusting a spreadsheet and a manual
transfer days later.

**What it does:** A player wins a browser-game quest. The sponsor locks the prize as a
**time-locked Stellar claimable balance**: only the winner can claim before expiry, and the
sponsor can only reclaim after expiry (Stellar claimant predicates). No custodian, no custom
contract to deploy or audit, and both the lock and the claim are verifiable by transaction
hash. Testnet demo — no real funds.

**▶ Live demo: https://apidm22.github.io/orbitloot/** (static bundle: games + live
Horizon lookup + wallet signing; attestation needs the Node server — see below) ·
**Repo:** https://github.com/apidm22/orbitloot

## ⏱ Judges: the 60-second path

1. **Live demo** (link above) — the 📋 **Quest Board auto-loads 9 real open quests
   (55 XLM)** from Horizon testnet, no account needed. Click any *Share / claim link*
   to see a quest's live state; play Star Catch / Memory Match at the top.
2. **Agent surfaces** — `npm run serve` then `curl -s localhost:4173/api` (JSON API:
   quests, unsigned lock prepare, winner-onboarding prepare), or `npm run mcp`
   (zero-dependency MCP server, 6 tools — [mcp/README.md](mcp/README.md)).
3. **Proofs you can re-run** — `npm test` (66 tests), `npm run proof` (lock→claim),
   `npm run proof:onboard` (brand-new winner with no account, onboarded by the
   sponsor, claims 5 XLM + 25 test USD — hashes below), and the MPP agent-payment
   example in `examples/agent-mpp/`.

![Star Catch gameplay](docs/star-catch.gif)

**Demo video:** [docs/demo.mp4](docs/demo.mp4) (102s, real captures incl. Quest Board + agent surfaces; shot list in [docs/VIDEO.md](docs/VIDEO.md)).

| Star Catch | Memory Match |
|---|---|
| ![Star Catch, level 1 mid-game](docs/star-catch.png) | ![Memory Match, one pair matched](docs/memory-match.png) |

![Quest form and live Horizon state: a real claimable-by-winner balance on testnet](docs/quest-escrow.png)

![Quest Board: 9 live open quests, 55 XLM, auto-loaded from Horizon](docs/quest-board.png)

*Quest Board on the live demo (headless Chromium, 14 Dec 2026): 9 open quests,
55 XLM total locked, 9 claimable now — read live from Horizon, not mock data.*

![Agent API + MCP: real /api/health and MCP tools/list output](docs/agent-surfaces.png)

*Agent surfaces (real output, 14 Dec 2026): the JSON API endpoint index and the
MCP server's 6 tools. Agents prepare unsigned XDR; sponsors sign.*

*All screenshots are the real running demo (headless Chromium, 13–14 Dec 2026) — the Horizon
panel above is showing an actual unclaimed testnet quest, not a mock.*

## How to run

Requires Node ≥ 20. No environment variables or secrets are needed.

```bash
npm install
npm test            # 66 unit tests: validation, predicates, Horizon parsing, attestation, Quest Explorer/Board, agent API/bots/widget, MCP, MPP-example pins, winner onboarding
npm run bot:selftest # Telegram + Discord adapters, token-free selftest (stub API)
npm run serve       # game + API at http://localhost:4173
npm run mcp         # MCP server on stdio for AI agents (see mcp/README.md)
npm run proof       # full testnet flow: Friendbot fund -> lock reward -> winner claims
npm run proof:asset # issued-asset (test USD) lock -> claim, with trustlines
npm run proof:batch # batch: lock prizes for 2 winners in ONE transaction
npm run proof:onboard # brand-new winner (no account) onboarded by sponsor, then claims
npm run build:static # static-hostable bundle in dist-static/ (see docs/HOSTING.md)
```

- `npm run serve` — if port 4173 is taken it says so; use `PORT=4174 npm run serve`.
  Even without `npm install` the games and Horizon lookup work; attestation and in-browser
  wallet signing degrade gracefully with an on-page explanation.
- `npm run proof` — creates throwaway **testnet-only** sponsor/winner keypairs in `.wallet/`
  (mode 600, gitignored) on first run, funds them via Friendbot, locks 5 XLM, and the winner
  claims it, printing both tx hashes with explorer links (~25s). The attestation server
  likewise creates a throwaway testnet attester key in `.wallet/`. **Never use those keys on
  mainnet.** Testnet XLM has no value.
- `npm run proof:asset` / `proof:batch` — same idea for an issued asset and for batch
  multi-winner locking (details + hashes below). The test USD is a throwaway testnet
  asset from a Friendbot-funded issuer — **demo only, no value, not real USDC**; it proves
  the trustline + issued-asset path a mainnet stablecoin would use unchanged.
- Hosted demo: live at **https://apidm22.github.io/orbitloot/** (GitHub Pages).
  `npm run build:static` produces that bundle, which any static host can serve
  (games + live Horizon + wallet signing; attestation needs the Node server and the
  page says so). Free hosting options + steps: [docs/HOSTING.md](docs/HOSTING.md).

## What's in the demo

- **Two quest games, 3 levels each** (difficulty ramps: faster stars / more pairs):
  ⭐ Star Catch (mouse / touch / ← → keys) and 🧠 Memory Match (click / tap / Tab + Enter).
  Timer bar, score HUD, clear win/lose overlays, next-level progression. Responsive layout
  (verified at 390px mobile width, no horizontal overflow) and keyboard-only play.
- **Server-signed win attestation:** after a win, `POST /api/attest` signs the result
  (game, level, score, winner address, timestamp, one-time nonce, lock binding) with the
  server's Stellar key. The server refuses losing **and implausible** scores (per-level
  caps — `score=99` is rejected), attestations expire in 15 minutes, and the lock flow
  verifies **and consumes** the nonce before signing, so a signed win cannot be replayed
  for a second lock. See "Anti-cheat, honestly" for exact limits.
- **Quest-create form:** sponsor sets prize, asset (**XLM or test USD**, a demo issued
  asset — see above), winner address (full StrKey checksum validation), and claim window.
  With the [Freighter](https://freighter.app) wallet (now Varial) connected on testnet,
  the sponsor locks the prize in-browser; without it, the form validates the quest and
  points to the fallback proof scripts above. **Batch mode** locks prizes for up to 20
  winners in one transaction (batch lock is proven on-chain via the proof script —
  tx hash below; Freighter UI batch signing uses the same signing path but has **not**
  been tested against the real extension).
- **Live quest state from Horizon:** look up any claimant address or claimable-balance id
  and see 🟢 claimable-by-winner / 🟠 expired–sponsor-can-reclaim / ⚪ claimed-gone,
  with expiry countdown and stellar.expert links. **Shareable claim links**
  (`?balance=<id>`) auto-load a quest, `?sponsor=<G…>` loads a sponsor's quest list
  ("Quests I sponsored"), and every quest card carries its share link. If the wallet is
  connected as the entitled claimant, a Claim button appears.
- **🧭 Quest Explorer (v0.5):** anyone can browse a sponsor's open quests — paste a
  sponsor G-address (checksum-validated) or hit **“Load demo quests”**, which resolves
  the live demo quest's sponsor from Horizon and lists their quests. Cards show amount +
  asset, status chip (🟢 claimable by winner / 🟠 expired–sponsor can reclaim), human
  expiry (“expires in 31d 12h”), shortened winner/balance id, share/claim deep link and
  stellar.expert link; a stats strip totals open quests, total locked per asset, and
  quests expiring within 7 days; All / Claimable now / Expired filters, soonest expiry
  first. **Judges, 10 seconds:** open the live demo, scroll to Quest Explorer, click
  “Load demo quests” — the quests you see (9 seeded demo quests, 55 XLM total at
  seeding on 14 Dec) are real unclaimed testnet balances, read live
  from Horizon (`claimable_balances?sponsor=…`, paginated), not mock data.
- **📋 Quest Board (v0.7):** open quests aggregated across a **curated sponsor
  registry** (`CURATED_SPONSORS` in `src/quest.js`, currently the demo sponsor),
  each sponsor queried live from Horizon and merged soonest-expiry first, with
  sponsor/open/total-locked/claimable/expiring-≤7d stats and All / Claimable /
  Expired filters. It loads automatically on page open. Horizon has no global
  claimable-balance list (sponsor/claimant filters only), so the board is
  disclosed as curated in the UI — not a claim to list every quest on Stellar;
  any unlisted sponsor is browsable in the Explorer by address. One sponsor's
  Horizon lookup failing warns and renders the rest instead of blanking.
- **Zero build step:** vanilla HTML/JS served by a tiny Node server; the browser imports
  the same `src/quest.js` logic the unit tests cover.

## Agent & community API (v0.6)

Communities don't live in a quest form — they live in Discord/Telegram, and
increasingly an AI agent runs the event. So OrbitLoot exposes the escrow as a
small JSON API (`npm run serve`; `GET /api` lists endpoints). The key design
rule: **agents and bots prepare, sponsors sign.** Nothing here holds a sponsor
key, so a bot can create a quest for a community without ever being able to
spend the sponsor's funds.

| Endpoint | What it does |
|---|---|
| `GET /api/health` | version, network, attester, endpoint list |
| `GET /api/quests?sponsor=G…[&filter=all\|claimable\|expired]` | sponsor's open quests, live from Horizon (same Explorer logic as the UI), with stats + claim links |
| `GET /api/quest/<balanceId>` | one quest; 404 = claimed/gone |
| `POST /api/quest/prepare` | validate `{sponsor, winner, amount, asset?, expiryDays?\|expiresAtUnix?\|expiresInMinutes?}` → **unsigned** lock-transaction XDR + human summary + sponsor-board link. Sponsor signs in Freighter/Stellar Lab within 15 min |
| `POST /api/onboard/prepare` | validate `{sponsor, winner, asset?, startingBalanceXlm?}` → **unsigned** winner-onboarding XDR (create account + sponsored trustline, v0.9 below); refuses if the winner account already exists. Sponsor signs; winner co-signs for issued assets |
| `POST /api/attest`, `POST /api/verify` | win attestation (see anti-cheat section) |

```bash
curl -s localhost:4173/api/quests?sponsor=GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR
curl -s -X POST localhost:4173/api/quest/prepare -H 'content-type: application/json' \
  -d '{"sponsor":"G…","winner":"G…","amount":"5","expiryDays":7}'
# -> { unsignedXdr, summary, links: { sponsorBoard, claimTemplate }, … }
```

Bad input is rejected with a clear error (StrKey checksum, amount caps,
winner ≠ sponsor, expiry 60s–365d; an unfunded sponsor gets "fund it first").
The claim link (`?balance=<id>`) can only exist after the lock lands — the
balance id is minted by that transaction — so prepare returns the board link
plus the claim-link template, and `/api/quests` lists the real claim link
once it's on-chain. CORS is open on `/api/*` so browser agents/widgets can call it.

**Telegram bot** (`bots/telegram.mjs`, zero new dependencies, Bot API via
fetch): `/quests <sponsor>`, `/claim <balanceId>`, and
`/quest <sponsor> <winner> <amount> [expiryDays] [asset]` which replies with
the unsigned XDR for the sponsor to sign. **Discord** (`bots/discord.mjs`):
webhook quest-board embeds (no bot account needed) plus slash-command
definitions (`/quests`, `/claim`, `/quest`) and an interaction handler sharing
the same command logic. Verify both without any token:

```bash
npm run bot:selftest   # parsing/formatting/prepare round-trip vs a stub API
```

**Embeddable widget** — a community site shows a sponsor's live open quests
(read straight from Horizon, no OrbitLoot server, no mock data):

```html
<div data-orbitloot-sponsor="G…SPONSOR"></div>
<script type="module" src="https://apidm22.github.io/orbitloot/widget.js"></script>
```

Optional `data-orbitloot-base`, `data-orbitloot-limit`, `data-orbitloot-title`
attributes; each quest links to its claim page.

Honest limits: going live needs the **operator's own** Telegram bot token
(@BotFather) / Discord webhook or app — no token ships in this repo, and the
Discord slash-command hosting (interactions endpoint + signature verification)
is a tested handler stub, not a hosted bot. The API/bots need the Node server
(the static GitHub Pages demo has no `/api`; the widget works there because it
reads Horizon directly). Everything is testnet; prepare builds testnet XDR only.

## MCP server (v0.7) — agents run quests

Communities are increasingly run by AI agents, so OrbitLoot also speaks
the **Model Context Protocol**: `npm run mcp` starts a zero-dependency
MCP server over stdio (newline-delimited JSON-RPC 2.0, hand-rolled
framing — no MCP SDK, no new packages; `initialize` / `ping` /
`tools/list` / `tools/call`). Same rule as everywhere else: **agents
prepare, sponsors sign** — no tool holds or asks for a secret key.

| Tool | What it does |
|---|---|
| `orbitloot_list_quests {sponsor, filter?}` | sponsor's open quests, live from Horizon, with stats + claim links |
| `orbitloot_get_quest {balanceId}` | one quest; `found:false` = claimed/gone (on-chain proof) |
| `orbitloot_demo_quests {}` | the seeded live demo quests, no address needed |
| `orbitloot_quest_board {filter?}` | curated multi-sponsor board, merged + stats (disclosed as curated) |
| `orbitloot_prepare_quest {sponsor, winner, amount, asset?, expiryDays?}` | **unsigned** lock XDR + summary + links; sponsor signs in Freighter within 15 min |
| `orbitloot_verify_attestation {attestation, expectedAttester?, …}` | signature/freshness/binding check, fail-closed (below) |

```bash
claude mcp add orbitloot -- node /absolute/path/to/orbitloot/mcp/server.mjs
# generic MCP stdio config:
# { "mcpServers": { "orbitloot": { "command": "node",
#     "args": ["/absolute/path/to/orbitloot/mcp/server.mjs"] } } }
```

Full client config, example session and env vars: [mcp/README.md](mcp/README.md).
Honest limits: stdio only (no hosted/HTTP MCP endpoint; the client spawns
the process), prepare is not a lock until the sponsor signs+submits, the
board is curated (no global Horizon list exists), and attestation
verification is check-only and fail-closed — `valid:true` requires the
attester key pinned (`expectedAttester` or `ORBITLOOT_ATTESTER`), and the
one-time nonce is still consumed via the issuing server's
`POST /api/verify` with `consume:true` before any lock.

## Agent payments (MPP example) (v0.8)

Agents can also **pay** for OrbitLoot services, not just call them:
[`examples/agent-mpp/`](examples/agent-mpp/README.md) is an isolated example
where an agent pays an **MPP (Machine Payments Protocol) charge** of
0.01 testnet XLM — native-XLM SAC transfer, pull mode, no external
facilitator — to `POST /api/agent/quest-prepare`, and receives a prepared
unsigned quest-lock XDR in return. The fee is a **platform fee for the
prepare service; it does not fund the prize** (the sponsor still signs the
lock from their own wallet). Validation runs before charging, so a malformed
quest costs the agent nothing.

Verified end-to-end on testnet 14 Dec 2026: fee tx
[`f36e0502…d4cd0`](https://stellar.expert/explorer/testnet/tx/f36e0502c3756a12b682cfcca85c2bf1d92cb7a0995bf9a5209a7f42318d4cd0)
(agent `GAMDEWCX…DFU7A` → platform `GCIO4E2T…SNWASU`, SAC
`invoke_host_function`, successful, +0.01 XLM to the platform per run).
Run it: `cd examples/agent-mpp && npm install && npm run demo`
(Friendbot throwaway keys; `npm run selftest` is the offline check).

Honest limits: it is an **isolated example**, not a hosted service — no
public endpoint, users, or revenue. It is isolated because
`@stellar/mpp@0.7.1` peers `@stellar/stellar-sdk ^15.1` while the main app
runs SDK `^17.5`; the main app was not downgraded (a test guards the pins),
and the example carries its own ~80-package install. Testnet-only by
construction; a mainnet stablecoin fee is a currency-config change that is
not implemented or claimed. x402 is not implemented.

## Winner onboarding (v0.9) — brand-new winners can claim

The classic claim friction: a winner who has never used Stellar has **no account**,
so they cannot claim anything (and an issued-asset prize also needs a trustline).
OrbitLoot's sponsor fixes that in **one transaction** — the prize can even be locked
before the winner's account exists (claimable-balance claimants need no account):

1. `create_account` — sponsor creates the winner's account with **1.01 XLM**
   (1.0 XLM = the 2-base-reserve account minimum, + 0.01 fee buffer);
2. `begin_sponsoring_future_reserves` → `change_trust` (source: winner) →
   `end_sponsoring_future_reserves` — the issued-asset trustline's 0.5 XLM reserve
   is **held by the sponsor** (sponsored reserve), so the winner's minimum balance
   does not rise and they need no XLM of their own.

**Proven end-to-end on testnet, 14 Dec 2026** (`npm run proof:onboard`, fresh
keypair each run; winner account verified absent from Horizon — HTTP 404 — before
onboarding, winner `GAR5CYJF…DBME`):

| Step | Tx |
|---|---|
| Lock 5 XLM + 25 test USD to the not-yet-existing winner (1 tx, 2 ops) | [`5963715e…`](https://stellar.expert/explorer/testnet/tx/5963715eabe52b7edda58954fe811a69360c4452fc0a37d3ab20dbf5343fb78c) |
| Sponsor onboards winner: create_account 1.01 XLM + sponsored USD trustline (4 ops) | [`2676c5e5…`](https://stellar.expert/explorer/testnet/tx/2676c5e55f22eca9c7af1f5215ffc29c8393b5f14910e614a83f259b0f3560bb) |
| Winner claims both prizes themselves (1 tx, 2 ops) | [`9e3bc7dd…`](https://stellar.expert/explorer/testnet/tx/9e3bc7ddd25afdaaae3f79dfbb6ae328b3439ce54178055c903059b82ea0988d) |

After onboarding Horizon showed the winner at 1.01 XLM with a USD trustline
(balance 0), 1 subentry, `num_sponsored: 1`; after claiming, 6.00998 XLM +
25 test USD (demo asset, no value). The onboarding transaction is built by the
same code the API serves: `POST /api/onboard/prepare` returns it **unsigned**
(agents/bots prepare, humans sign), and refuses with a clear error if the winner
account already exists. Pure plan/reserve logic is in `src/onboard.js`, unit-tested.

Honest limits: onboarding is **not free for the sponsor** — outlay is 1.51 XLM per
brand-new issued-asset winner (1.01 starting balance, which becomes the winner's,
plus the 0.5 sponsored reserve locked while the trustline exists; 1.01 XLM for a
native-only prize). On mainnet that is a real per-winner subsidy the organiser
chooses to pay. The winner must hold their own keypair and **co-sign** the
onboarding transaction when a trustline is sponsored (accepting a sponsored
reserve is the winner's act; native-only onboarding is sponsor-only). The
`create_account` path is for accounts that do not exist yet — an existing account
claims directly and only needs its own trustline. The web UI does not yet drive
this flow (API prepare + proof script; Freighter co-signing not UI-integrated).

## Escrow semantics (claimant predicates)

One `createClaimableBalance` operation creates the whole escrow — two claimants on the
same balance, with complementary time predicates:

| Claimant | Predicate | Meaning |
|---|---|---|
| Winner | `beforeAbsoluteTime(expiry)` | May claim **only before** expiry |
| Sponsor | `not(beforeAbsoluteTime(expiry))` | May reclaim **only at/after** expiry |

So the sponsor cannot snatch the prize back early, the winner cannot claim late, and nobody
— including OrbitLoot — custodies the funds in between. A claimed balance disappears from
Horizon, so looking the balance id up after a claim returns 404 ("claimed / gone"), which is
itself the on-chain proof the prize was paid. Settlement is ~5s and the fee is a fraction of
a cent, which is what makes many small community prizes practical. The identical flow works
unchanged on mainnet with real XLM or a stablecoin asset; this demo is testnet-only.

## Architecture

```
public/index.html     games + quest/batch forms + Horizon panel + Quest Explorer + Quest Board (vanilla JS)
src/quest.js          pure logic, unit-tested, THE shared implementation for browser,
                      server, proof scripts and tests: StrKey checksum validation,
                      quest/batch/asset validation, claimant predicates (claimantSpecs
                      + sdkClaimants), level configs, score caps, Horizon parsing,
                      sponsor quest list, Quest Explorer rows/stats/filters/pagination,
                      curated Quest Board registry/merge/stats, deep links,
                      attestation payload
src/attest.js         attestation service: sign / verify / one-time-nonce consume,
                      expiry + lock binding (throwaway testnet key)
src/agent.js          agent/community pure logic: prepare-request validation, bot
                      command parsing/formatting, Discord embeds/slash parsing, links
src/onboard.js        winner-onboarding pure logic: reserve maths, plan, validation
src/prepare.js        unsigned lock + onboarding XDR builders (humans sign; no keys held)
src/horizon.js        shared Horizon read client for server + MCP (pagination,
                      balance lookup, account sequence; read-only, no keys)
mcp/server.mjs        zero-dependency MCP server over stdio (JSON-RPC framing)
mcp/tools.mjs         MCP tools: list/get/demo/board/prepare/verify (shared logic)
mcp/README.md         MCP client config (Claude Code / generic), tools, limits
public/widget.js      embeddable live-quest widget (Horizon-direct, no server)
bots/                 telegram.mjs (long-polling) + discord.mjs (webhook/slash)
                      + handler.mjs shared command handler; token-free --dry-run
scripts/serve.mjs     static server + agent API (GET /api, /api/health, /api/quests,
                      /api/quest/<id>, POST /api/quest/prepare, /api/onboard/prepare,
                      /api/attest, /api/verify)
scripts/proof-testnet.mjs   end-to-end proof: Friendbot -> lock -> claim on testnet
scripts/proof-extended.mjs  issued-asset + batch + fresh-demo-quest proofs
scripts/proof-onboard.mjs   brand-new winner onboarding + claim proof (v0.9)
scripts/build-static.mjs    static-hostable bundle (dist-static/)
examples/agent-mpp/   isolated MPP charge example (own package.json, SDK 15.1 pin;
                      agent pays 0.01 testnet XLM fee -> unsigned quest XDR)
test/                 66 tests (node:test, no framework dependency)
docs/                 real screenshots/GIF, HOSTING.md, demo video
```

One dependency (`@stellar/stellar-sdk`), used for transaction building and attestation
signing; the browser loads the SDK bundle from `node_modules` only when wallet signing is
actually requested. The MCP server adds no dependency at all — its read tools run on
plain Node ≥ 20 fetch, and prepare/verify lazily reuse the same SDK-backed modules.

## Anti-cheat, honestly

What the attestation does, exactly:

- The server signs only **plausible** winning scores: per game/level caps
  (Star Catch = target + same-frame slack; Memory Match = pairs on the board).
  A fabricated `{"score": 99}` POST is refused with HTTP 400 — this was a real
  hole found in self-review and is now covered by regression tests.
- The signed payload names the winner address and is **bound to a specific lock**
  (lock-intent id); the lock flow calls verify with `consume: true` and the expected
  winner/binding before building the transaction, and blocks if it fails.
- Nonces are **one-time** (server-side registry): replaying the same attestation for
  a second lock is rejected. Attestations **expire after 15 minutes**, verification
  requires this server's attester key (self-signed fakes are rejected), and tampered
  payloads fail signature/structure checks. The nonce registry is in-memory, so a
  server restart invalidates outstanding attestations (fail-closed; re-request one).
- A sponsor can still lock a **manual quest** with no attestation attached (e.g.
  pre-locking a prize before the game) — the UI labels that state explicitly; the
  gate applies whenever an attestation is attached.

What it does **not** do: make browser gameplay cheat-proof. A determined player can
automate inputs to reach a plausible score, and the server cannot tell. Quests with
meaningful prizes should validate gameplay server-side (authoritative game state)
before attesting; the escrow flow itself doesn't change.

## Live testnet proof

| Run | Lock 5 XLM | Winner claim |
|---|---|---|
| 13 Dec 2026, v0.2 (sponsor `GCVVPDB7…IN7PR`, winner `GAXLEDY6…PHOWV`) | [`4faf819c…`](https://stellar.expert/explorer/testnet/tx/4faf819c4738a02502a519647a10209076cab9ed7807f657084812bb5665ebce) | [`a7186dae…`](https://stellar.expert/explorer/testnet/tx/a7186daeac623874220069fed6ac703e26ae6b8723044c61929f494fc7890ac0) |
| 13 Dec 2026, clean-clone QA run of `npm run proof` from a fresh copy with new throwaway keys | [`2f1e5aec…`](https://stellar.expert/explorer/testnet/tx/2f1e5aecfa7e40466db874d83ac48942613299f40d15436861a11943fd91bf54) | [`119f9fba…`](https://stellar.expert/explorer/testnet/tx/119f9fbac74677fe1beaf35238c6382d38eae24389a1f66d6fbed661c663191e) |
| 13 Dec 2026, v0.1 | [`ab112128…`](https://stellar.expert/explorer/testnet/tx/ab112128b8b0f1ce4d81507e3cf6520e1854f8491dd6ddf0d286d3992b65bbab) | [`929774fa…`](https://stellar.expert/explorer/testnet/tx/929774fa2f802f743460d7f21e5561a0611959166d04e1623d1e931c06af7b0a) |

More v0.4 proofs (13 Dec 2026):

| Flow | Lock | Claim |
|---|---|---|
| Issued asset: 25 test USD (`USD:GB47I4L2…JWOA5`, demo asset, trustlines opened for sponsor+winner) | [`fc68c04a…`](https://stellar.expert/explorer/testnet/tx/fc68c04a013f91adce0dea1bed5fe420229ee8c4054ed77871c60b33ca7b848d) | [`73673a8c…`](https://stellar.expert/explorer/testnet/tx/73673a8ce1ee7a2c5c667887e09f761524c74d651c7af425212a1b88301543e9) |
| Batch: 2 winners (2 + 3 XLM) locked in **one transaction with 2 operations** | [`7c37c8b6…`](https://stellar.expert/explorer/testnet/tx/7c37c8b632ce9ea071a0d1718b881778045dcfd076579cb9d50499a959536d67) | [`c227e71b…`](https://stellar.expert/explorer/testnet/tx/c227e71bdee4fdc6536686f5ca822af569124d33e782fb9a0acadc27e911b840) + [`2e75f1aa…`](https://stellar.expert/explorer/testnet/tx/2e75f1aa54b5e91231721e39bfd0f109a126bb909f2a27a27207eb3a4345480e) |

Try the Horizon panel yourself:

- **Live unclaimed quest** (locked 13 Dec, winner may claim until **15 Jan 2027** — still
  claimable throughout judging; after that it flips to sponsor-can-reclaim): balance id
  `00000000c55191fb6b6adc44a6edb38764e466c9be1839ce76a1d143d187d17aa54b3dea`,
  lock tx [`348976ab…`](https://stellar.expert/explorer/testnet/tx/348976abacb59845cb8524e5fc60a0e5a62401b83d65408af2627c89bd1e2e55).
  Deep link: https://apidm22.github.io/orbitloot/?balance=00000000c55191fb6b6adc44a6edb38764e466c9be1839ce76a1d143d187d17aa54b3dea
  (The earlier demo quest `00000000bfdc5e0d…`, claimable until 20 Dec 2026, is superseded.)
- **Claimed quest:** balance id
  `00000000d026fd6014326d6372b80f087afbe6cc39ede3f727055a97c5f602acb4163f9a` (v0.2 run)
  returns "claimed / gone", matching the claim tx above.

## Status / honesty box

Working now, verified 13–14 Dec 2026 (13 Dec clean-clone QA: fresh copy →
`npm install` → `npm test` 23/23 at that version → `npm run serve` smoke incl.
attest/verify, score=99 rejection, consume + replay rejection → `npm run proof`,
`proof:asset`, `proof:batch` lock+claim on testnet → static bundle served by a plain
file server; 14 Dec v0.5: `npm test` 32/32 and the Quest Explorer rendered headless
against live Horizon, showing the real demo quest): both games with levels,
hardened attestation, quest + batch forms, XLM/test-USD assets, shareable claim links,
sponsor quest list, live Horizon lookup, Quest Explorer, and the complete
lock→claim escrow flow. 14 Dec v0.6: `npm test` 44/44, `npm run bot:selftest`
(Telegram 9/9 + Discord 8/8, token-free), and a live serve smoke — `/api/quests`
listed the demo sponsor's 9 open quests (55 XLM) from Horizon and
`POST /api/quest/prepare` returned an unsigned XDR that decodes to the exact
escrow with zero signatures. 14 Dec v0.7: `npm test` 59/59 (incl. MCP protocol/
tools against a stub Horizon + a spawned-stdio smoke, and Quest Board merge/
stats), a live MCP smoke against the real demo sponsor (`initialize` +
`tools/list` + `orbitloot_demo_quests` → 9 open quests, 55 XLM, all
claimable-by-winner; `orbitloot_quest_board` aggregated the same 9;
`orbitloot_prepare_quest` returned unsigned XDR, not submitted), a serve
smoke (`/api/health` v0.7.0, `/api/quests` 9 open / 55 XLM), a static-bundle
build + serve smoke, and the Quest Board rendered headless from the static
bundle against live Horizon (9 quest cards, stats 1 sponsor / 9 open /
55 XLM / 9 claimable; no horizontal overflow in the CDP scrollWidth check).
14 Dec v0.8: `npm test` 61/61; the isolated MPP example paid a real
0.01 testnet XLM charge end-to-end (402 -> SAC transfer -> receipt ->
unsigned quest XDR; tx `f36e0502…d4cd0` above) with its offline selftest
green, main app still on SDK 17.5. 14 Dec v0.9: `npm test` 66/66;
sponsor-funded winner onboarding proven live (lock to a non-existent
winner account → create_account + sponsored trustline → winner claims
5 XLM + 25 test USD; txs `5963715e…` / `2676c5e5…` / `9e3bc7dd…` above),
`POST /api/onboard/prepare` smoke-tested (fresh winner → unsigned XDR,
existing winner → HTTP 400), Quest Board + agent-surfaces screenshots
refreshed from the live demo / real API+MCP output, demo video extended
to 102s with those captures.

Not yet / caveats:

- **Freighter/Varial in-browser lock/claim is tested against the real extension**
  (Varial v5.54.0, formerly Freighter — official GitHub release, testnet, 13 Dec 2026):
  connect → lock 1 XLM from the UI
  ([`b42017f0…`](https://stellar.expert/explorer/testnet/tx/b42017f063d0da2cdea92274e94db64db42e72c25ca47c2099edef3c084a52f8))
  and claim via the deep-link quest card
  ([`4d9e83ce…`](https://stellar.expert/explorer/testnet/tx/4d9e83ceec2ad9d17b4f724e6f94b493535fe53f744c69862d43a58794594b16)).
  It uses the extension's external-message protocol and still degrades to the
  paste-address + proof-script fallback if anything doesn't respond. **Batch:**
  the batch lock itself is proven on-chain via the proof script (one tx, 2 winners,
  hash above); Freighter UI batch signing uses the same signing path as the tested
  single lock but has **not** been tested against the real extension.
- Browser gameplay is not cheat-proof (see anti-cheat section for exact attestation limits).
- No leaderboard or persistent quest database: quest state lives on Horizon (sponsor list,
  Quest Explorer and claim links read it live), which is the point — but there is no
  off-chain history once a balance is claimed. The Explorer therefore lists only
  still-open quests; a claimed quest shows as “claimed / gone” when looked up by id.
- Claiming an issued asset needs a trustline first. For a brand-new winner the
  sponsor can now create the account + sponsored trustline in one transaction
  (v0.9, proven above, API-preparable) — but the web UI does not drive that flow
  yet, the winner must co-sign for issued assets, and the sponsor pays the
  1.01–1.51 XLM onboarding outlay per new winner.
- Bots/API need an operator-run Node server and the operator's own
  Telegram/Discord token to go live (none ships in the repo); Discord slash
  hosting is a tested handler stub. See "Agent & community API" honest limits.
- The MCP server is stdio-only and local (no hosted endpoint); the Quest
  Board aggregates a disclosed curated registry because Horizon has no
  global claimable-balance list — it does not list every quest on Stellar,
  and today the registry contains only the demo sponsor. MCP attestation
  verification does not consume the one-time nonce (the issuing server's
  `/api/verify` consume step still gates the lock).
- The MPP payment example is isolated and local (own SDK 15.1 pin, in-memory
  replay store, no hosted endpoint); its fee gates quest *preparation* only
  and does not fund prizes. See `examples/agent-mpp/README.md`.
- Testnet only in this demo; mainnet is not enabled here.

## Why claimable balances (judging notes)

- **Working product:** clone-and-run in three commands (or click the live demo at
  https://apidm22.github.io/orbitloot/), two
  playable quest games, live Horizon state with shareable claim links, a public Quest
  Explorer anyone can browse without an account, and repeated
  lock→claim runs on testnet with tx hashes above — XLM, issued asset, and batch —
  including one from a clean clone with fresh keys.
- **Innovation:** escrow semantics (winner-before-expiry / sponsor-after-expiry) with no
  smart contract, no custodian, and no audit surface — a Stellar-native primitive most
  entries won't use, applied to a use case (small quest prizes) it fits exactly; plus an
  agent-native surface (v0.6–0.8): bots/AI agents prepare unsigned lock XDR over a JSON
  API or a zero-dependency MCP server (`npm run mcp`, six tools) and sponsors sign, so
  automation never needs custody of sponsor keys; and an agent can pay for that
  preparation with a real MPP charge settling on testnet (isolated example, tx above) —
  the 2026 agentic-payments rail, composed with the escrow primitive instead of bolted on.
- **Market fit:** named users with a real trust/manual-payment pain (community, game, and
  event organisers paying many small prizes); batch locking pays many winners in one
  transaction, the issued-asset path is proven with trustlines (mainnet = point it at a
  real stablecoin issuer), ~5s settlement / sub-cent fees make the unit economics work,
  and the product meets organisers where they already are — Telegram/Discord bots, an
  embeddable quest widget for community sites (operator token required to go live), an
  MCP server for agent-run communities, a per-call MPP platform fee as the first stated
  revenue model (proven on testnet, no users/revenue yet), sponsor-funded onboarding
  so a winner with no Stellar account at all can claim (v0.9, sponsored trustline,
  proven by tx hash), and a public Quest Board/Explorer anyone can
  browse without an account (curated registry, disclosed — Horizon has no global list).
- **Code quality:** one dependency, zero build step, one pure-logic implementation shared
  by browser/server/proof-scripts/tests (no duplicated predicates), full StrKey checksum
  validation, 66 unit tests incl. exploit regressions, Quest Explorer/Board edge cases and agent-API/bot/widget/MCP/MPP-pin/onboarding logic
  (run via `npm test`; a GitHub
  Actions workflow file exists in the project but is not yet on GitHub — the push
  token lacked the `workflow` scope, so CI is not claimed as live), honest limitations
  documented, no secrets in the repo (throwaway testnet keys are gitignored, mode 600).

Built for Stellar Hacks: Full Orbit (DoraHacks), Dec 2026. MIT licence (see LICENSE).
