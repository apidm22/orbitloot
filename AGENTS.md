# OrbitLoot — run instructions for agents/judges

Node ≥ 20, zero build step, Stellar **testnet only** (no real funds). v0.9.0.

```bash
npm install
npm test             # 66 unit tests (quest logic, Horizon parsing, attestation,
                     #   Quest Explorer/Board, agent API prepare, bots, widget, MCP,
                     #   MPP-example pin guard, winner onboarding)
npm run serve        # demo + agent API at http://localhost:4173 (GET /api lists endpoints)
npm run mcp          # MCP server on stdio (mcp/README.md has client config)
npm run bot:selftest # Telegram + Discord adapters, token-free (stub API)
npm run proof        # end-to-end testnet: Friendbot fund -> lock prize -> winner claims
npm run proof:asset  # issued-asset (test USD) lock -> claim with trustlines
npm run proof:batch  # batch multi-winner lock in one transaction
npm run proof:onboard # brand-new winner (no account) onboarded by sponsor, claims
npm run build:static # static bundle in dist-static/ (docs/HOSTING.md)
# MPP example (isolated): cd examples/agent-mpp && npm install && npm run demo
#   (npm run selftest = offline check; own SDK 15.1 pin, see below)
```

Notes:
- `.wallet/` holds throwaway testnet keys (mode 600, gitignored), created on first run.
  Never print/commit them; never use them on mainnet.
- Layout: `public/index.html` (UI incl. Quest Board, imports `/quest.js`), `public/widget.js`
  (embeddable live-quest widget, imports `./quest.js` from its own origin),
  `src/quest.js` (pure logic, tested, shared by UI/server/scripts/tests),
  `src/attest.js` (attestation service: score caps, one-time nonce consume,
  expiry, lock binding), `src/agent.js` (agent/community pure logic: prepare
  validation, bot parsing/formatting, Discord embeds/slash),
  `src/onboard.js` (winner-onboarding pure logic: reserve maths + plan),
  `src/prepare.js` (unsigned lock + onboarding XDR builders — humans sign,
  no keys held),
  `src/horizon.js` (shared Horizon read client for serve + MCP: sponsor
  pagination, balance lookup, account sequence; read-only),
  `mcp/server.mjs` + `mcp/tools.mjs` + `mcp/README.md` (zero-dep MCP over
  stdio: list/get/demo/board/prepare/verify; stdout is protocol, logs to
  stderr; read tools need no install, prepare/verify lazily import the SDK),
  `bots/telegram.mjs` + `bots/discord.mjs` + `bots/handler.mjs` (zero new deps;
  token from env only, `--dry-run` selftest needs none),
  `scripts/serve.mjs` (static + agent API: `GET /api`, `/api/health`,
  `/api/quests?sponsor=`, `/api/quest/<balanceId>`, `POST /api/quest/prepare`,
  `POST /api/onboard/prepare`, `/api/attest`, `/api/verify`; CORS open on `/api/*`),
  `scripts/proof-testnet.mjs`, `scripts/proof-extended.mjs`,
  `scripts/proof-onboard.mjs`, `scripts/lib.mjs`,
  `scripts/build-static.mjs` (copies widget.js too), `test/`.
- Agent API rule: bots/agents/MCP prepare UNSIGNED XDR, sponsor signs in Freighter.
  Claim link (`?balance=<id>`) only exists after the lock lands; prepare returns
  sponsor-board link + claim template. Keep that wording honest.
- Bots go live only with the operator's own TELEGRAM_BOT_TOKEN /
  DISCORD_WEBHOOK_URL (env only, never commit); Discord slash hosting is a
  tested handler stub, not a hosted bot. Static demo has no `/api` — widget
  still works there (Horizon-direct).
- Freighter/Varial lock/claim tested against the real extension v5.54.0 on testnet
  (13 Dec 2026, tx hashes in README); paste-address + proof-script fallback remains.
  Batch lock is proven on-chain via the proof script only — Freighter UI batch
  signing is NOT real-extension tested; keep wording that exact.
- Quest Explorer (v0.5.0): public sponsor quest browsing from Horizon
  `claimable_balances?sponsor=…` (paginated, limit 50, cap 10 pages); pure logic
  in src/quest.js (explorerRows/Stats/filterExplorerRows), demo button resolves
  DEMO_BALANCE_ID's sponsor live. No mock data anywhere in the Explorer.
- Quest Board (v0.7.0): curated multi-sponsor aggregation — registry
  CURATED_SPONSORS + DEMO_SPONSOR in src/quest.js (curatedSponsors/
  mergeBoardRows/boardStats), UI section auto-loads, MCP
  orbitloot_quest_board shares the logic. Horizon has NO global
  claimable-balance list: always disclose the board as curated, never as
  "all quests on Stellar". Registry entries must be real checksum-valid
  addresses with labels — no placeholders (tests enforce).
- MCP verify_attestation is check-only + fail-closed: valid requires a
  pinned attester (expectedAttester arg or ORBITLOOT_ATTESTER env); it never
  consumes the nonce — the issuing server's /api/verify consume step gates
  locks. Keep that wording exact. MCP tests use a stub Horizon (offline,
  deterministic); live demo-sponsor smoke is manual, recorded in README.
- MPP example (v0.8.0): `examples/agent-mpp/` is an ISOLATED package —
  `@stellar/mpp@0.7.1` peers `@stellar/stellar-sdk ^15.1`, main app stays on
  SDK ^17.5, NEVER downgrade main app for it (test/mpp-pin.test.js guards).
  Agent pays 0.01 testnet XLM MPP charge (native SAC, pull mode, no
  facilitator) to POST /api/agent/quest-prepare, gets unsigned quest XDR;
  fee is platform fee, NOT prize funding. Verified tx f36e0502…d4cd0
  (14 Dec). Its .wallet/ + node_modules gitignored; keys mode 600, never
  printed. SDK15 axios RPC breaks behind some proxies — lib.mjs routes it
  through fetch only when proxy env present. Keep wording: example, not
  hosted service; testnet-only; x402 not implemented.
- Winner onboarding (v0.9.0): sponsor create_account (1.01 XLM) + sponsored
  trustline (begin/change_trust/end_sponsoring, winner co-signs issued;
  native-only sponsor-only) so a winner with NO account can claim; prize may
  be locked before the account exists. Proven 14 Dec: lock 5963715e…,
  onboard 2676c5e5…, claim 9e3bc7dd… (README). API POST /api/onboard/prepare
  refuses existing winner accounts. UI does NOT drive onboarding yet — keep
  wording exact. Sponsor outlay 1.51 XLM issued / 1.01 native per new winner.
- PLAN.md, MOCK-JUDGE.md, BUIDL-DRAFT.md, RESEARCH* are internal — exclude from
  the public repo.
