# OrbitLoot — run instructions for agents/judges

Node ≥ 20, zero build step, Stellar **testnet only** (no real funds).

```bash
npm install
npm test            # 23 unit tests (quest logic, Horizon parsing, attestation)
npm run serve       # demo at http://localhost:4173 (games, quest form, Horizon lookup)
npm run proof       # end-to-end testnet: Friendbot fund -> lock prize -> winner claims
npm run proof:asset # issued-asset (test USD) lock -> claim with trustlines
npm run proof:batch # batch multi-winner lock in one transaction
npm run build:static # static bundle in dist-static/ (docs/HOSTING.md)
```

Notes:
- `.wallet/` holds throwaway testnet keys (mode 600, gitignored), created on first run.
  Never print/commit them; never use them on mainnet.
- Layout: `public/index.html` (UI, imports `/quest.js`), `src/quest.js` (pure logic,
  tested, shared by UI/server/scripts/tests), `src/attest.js` (attestation service:
  score caps, one-time nonce consume, expiry, lock binding), `scripts/serve.mjs`
  (static + `/api/attest` + `/api/verify`), `scripts/proof-testnet.mjs`,
  `scripts/proof-extended.mjs`, `scripts/lib.mjs`, `scripts/build-static.mjs`, `test/`.
- Freighter/Varial lock/claim tested against the real extension v5.54.0 on testnet
  (13 Dec 2026, tx hashes in README); paste-address + proof-script fallback remains.
- PLAN.md, MOCK-JUDGE.md, BUIDL-DRAFT.md are internal — exclude from the public repo.
