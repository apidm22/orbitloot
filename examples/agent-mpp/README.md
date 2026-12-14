# Agent payments (MPP example) — isolated, testnet only

An AI agent pays for an OrbitLoot service with the **Machine Payments
Protocol (MPP) charge** intent on Stellar: `POST /api/agent/quest-prepare`
answers `402 Payment Required`, the agent automatically signs a Soroban SAC
transfer of **0.01 testnet XLM** (native XLM SAC, pull mode — the server
broadcasts, no external facilitator), retries, and receives a prepared
**unsigned quest-lock XDR** (same winner-before-expiry / sponsor-after
claimant predicates as the main app).

The 0.01 XLM is a **platform fee for the prepare service. It does not fund
the prize.** The prize is locked from the sponsor's own wallet when the
sponsor signs and submits the returned XDR — the "agents prepare, sponsors
sign" rule is unchanged, and this service never holds a sponsor key.

Verified end-to-end on testnet (14 Dec 2026): fee tx
[`f36e0502…d4cd0`](https://stellar.expert/explorer/testnet/tx/f36e0502c3756a12b682cfcca85c2bf1d92cb7a0995bf9a5209a7f42318d4cd0)
(agent `GAMDEWCX…DFU7A` → platform `GCIO4E2T…SNWASU`, `invoke_host_function`
SAC transfer, successful; the platform balance rose by exactly 0.01 XLM per
run). Testnet XLM is not money.

## Run it

```bash
cd examples/agent-mpp
npm install        # isolated deps, see "Why isolated" below
npm run selftest   # offline: validation, unsigned-XDR shape, unpaid -> 402
npm run demo       # Friendbot-funds throwaway keys, starts server, agent pays
```

`demo` prints the paid tx hash, the MPP receipt, and the unsigned XDR.
Or run the halves separately: `npm run server` (port 4174, `PORT` to change),
then `npm run client` in another terminal.

Throwaway testnet keys (agent / platform / winner) and the MPP challenge
secret are created in `.wallet/` (mode 600, gitignored) on first run and
funded by Friendbot. No accounts, API keys, or captcha faucets: native XLM
needs no trustline, which is why the fee is XLM here. A mainnet version
would charge a stablecoin SAC instead — that is a currency-config change,
but it is **not** implemented or claimed here; this example is testnet-only
by construction (testnet passphrase/Horizon/SAC are constants).

## Why isolated (the SDK pin trap)

`@stellar/mpp@0.7.1` declares a peer dependency on
`@stellar/stellar-sdk ^15.1.0`, while the main OrbitLoot app runs SDK
`^17.5.0`. Downgrading the main app for an example would risk the proven
Freighter/proof paths, so this folder is a self-contained package pinning
`@stellar/mpp 0.7.1` + `@stellar/stellar-sdk ^15.1.0` + `mppx 0.6.29`
(+ `viem 2.51.0`, which mppx 0.6.x peers, and `axios`, see below). Its
`node_modules/` and `.wallet/` are gitignored; the main app keeps its single
dependency. A main-repo test (`test/mpp-pin.test.js`) guards the pins so the
main app is never silently downgraded.

Known friction, honestly: the install is ~80 packages (mppx/viem tree) and
can be slow; SDK 15.1's axios-based Soroban RPC transport breaks behind some
HTTP proxies (misleading "Account not found"), so when a proxy is present in
the environment `lib.mjs` routes axios through global `fetch`
(opt out: `ORBITLOOT_MPP_NO_FETCH_ADAPTER=1`). Replay protection uses
`Store.memory()` — correct for this single-process example, not for a
multi-instance deployment (that needs a shared atomic store).

## Honest limits

- Example, not a hosted service: no public endpoint, no users, no revenue —
  it proves the payment rail composes with quest-prepare, nothing more.
- The fee gates *preparation* only. Locking, attestation and claiming are
  the main app's existing flows; MPP does not replace sponsor signing.
- Validation runs before charging, so a malformed quest costs the agent
  nothing (covered by the offline selftest).
- x402 is not implemented; MPP charge was chosen because it needs no
  facilitator/API key and settles in native XLM on testnet.
