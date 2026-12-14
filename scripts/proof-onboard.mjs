// OrbitLoot sponsor-funded winner onboarding proof (v0.9, testnet only):
//   npm run proof:onboard
// A brand-new winner with NO Stellar account at all (fresh keypair,
// account verified absent from Horizon) wins two prizes locked BEFORE
// their account exists: 5 XLM + 25 test USD (throwaway issued asset,
// no value, not real USDC). The sponsor then onboards them in ONE
// transaction built by the same prepare path the API serves
// (src/prepare.js prepareOnboarding -> unsigned XDR, signed here by
// sponsor + winner):
//   create_account (1.01 XLM = 1.0 reserve + 0.01 fee buffer)
//   begin_sponsoring_future_reserves (sponsor)
//   change_trust test USD (source winner, reserve held by sponsor)
//   end_sponsoring_future_reserves (source winner)
// The winner then claims BOTH prizes themselves. Every step is
// verified on Horizon; tx hashes are printed. Secrets only in
// .wallet/ (mode 600, gitignored), never printed.
import { Keypair, Operation, Asset, Claimant, TransactionBuilder, Networks }
  from "@stellar/stellar-sdk";
import { writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { validateQuest, questFromBalance, sdkClaimants, sdkAsset } from "../src/quest.js";
import { prepareOnboarding } from "../src/prepare.js";
import {
  HORIZON, server, loadOrCreate, ensureFunded, submit, submitSigned,
  claimantBalanceIds, newBalances, balanceGone,
} from "./lib.mjs";

const now = () => Math.floor(Date.now() / 1000);
const sponsor = loadOrCreate("sponsor");
const issuer = loadOrCreate("issuer");
await ensureFunded(sponsor, "sponsor");
await ensureFunded(issuer, "issuer (throwaway test USD issuer)");
const assetSpec = `USD:${issuer.publicKey()}`;
const usd = new Asset("USD", issuer.publicKey());

// Sponsor needs a test-USD trustline + >= 25 to lock.
let sponsorAcct = await server.loadAccount(sponsor.publicKey());
if (!sponsorAcct.balances.some((b) => b.asset_code === "USD" && b.asset_issuer === issuer.publicKey())) {
  await submit(sponsor, [Operation.changeTrust({ asset: usd })], "sponsor opens USD trustline");
  sponsorAcct = await server.loadAccount(sponsor.publicKey());
}
const sponsorUsd = Number(sponsorAcct.balances.find((b) => b.asset_code === "USD")?.balance ?? 0);
if (sponsorUsd < 25) {
  await submit(issuer,
    [Operation.payment({ destination: sponsor.publicKey(), asset: usd, amount: "100" })],
    "issuer pays sponsor 100 test USD (demo asset, no value)");
}

// Brand-new winner: fresh keypair, account must NOT exist on-ledger.
const winner = Keypair.random();
mkdirSync(new URL("../.wallet/", import.meta.url), { recursive: true });
const winnerPath = new URL(`../.wallet/onboard-winner-${Date.now()}.json`, import.meta.url);
writeFileSync(winnerPath,
  JSON.stringify({ publicKey: winner.publicKey(), secret: winner.secret() }), { mode: 0o600 });
chmodSync(winnerPath, 0o600);
const preCheck = await fetch(`${HORIZON}/accounts/${winner.publicKey()}`);
console.log(`\nbrand-new winner ${winner.publicKey()}`);
console.log(`winner account on Horizon before onboarding: HTTP ${preCheck.status} (404 = does not exist)`);
if (preCheck.status !== 404) throw new Error("winner account already exists — not a brand-new winner");

// 1) Lock both prizes to the not-yet-existing winner (one tx, 2 ops).
const expiry = now() + 3600;
const questXlm = validateQuest({
  amount: "5", winner: winner.publicKey(), sponsor: sponsor.publicKey(),
  expiresAtUnix: expiry, nowUnix: now(),
});
const questUsd = validateQuest({
  amount: "25", asset: assetSpec, winner: winner.publicKey(),
  sponsor: sponsor.publicKey(), expiresAtUnix: expiry, nowUnix: now(),
});
const pre = await claimantBalanceIds(winner.publicKey());
const lockTx = await submit(sponsor, [questXlm, questUsd].map((q) =>
  Operation.createClaimableBalance({
    asset: sdkAsset(Asset, q.asset), amount: q.amount, claimants: sdkClaimants(Claimant, q),
  })), "lock 5 XLM + 25 test USD for winner whose account does not exist yet");
const locked = await newBalances(winner.publicKey(), sponsor.publicKey(), pre);
if (locked.length !== 2) throw new Error(`expected 2 locked balances, found ${locked.length}`);
for (const b of locked) {
  const view = questFromBalance(b, now());
  console.log(`locked balance ${b.id}: ${view.amount} ${view.asset}, ${view.state}`);
  if (view.state !== "claimable-by-winner") throw new Error(`unexpected state ${view.state}`);
}

// Captured after the lock (claimable balances also count as sponsored
// entries) so the delta below isolates the trustline sponsorship.
const sponsoringBefore = (await server.loadAccount(sponsor.publicKey())).num_sponsoring ?? 0;

// 2) Onboard: unsigned XDR from the API prepare path, signed by both.
const prepared = await prepareOnboarding(
  { sponsor: sponsor.publicKey(), winner: winner.publicKey(), asset: assetSpec },
  {
    loadSequence: async (addr) => (await server.loadAccount(addr)).sequence,
    winnerAccountExists: async (addr) => (await fetch(`${HORIZON}/accounts/${addr}`)).ok,
  });
console.log(`\nprepare: ${prepared.summary}`);
console.log(`prepare signers required: ${prepared.onboarding.signers.length} (sponsor + winner)`);
const onboardTxObj = TransactionBuilder.fromXDR(prepared.unsignedXdr, Networks.TESTNET);
if (onboardTxObj.signatures.length !== 0) throw new Error("prepared XDR was not unsigned");
onboardTxObj.sign(sponsor, winner);
const onboardTx = await submitSigned(onboardTxObj,
  "sponsor onboards winner: create_account 1.01 XLM + sponsored USD trustline");
const opsRes = await fetch(`${HORIZON}/transactions/${onboardTx.hash}/operations`);
const ops = (await opsRes.json())._embedded.records;
console.log(`onboarding tx operations on Horizon: ${ops.map((o) => o.type).join(", ")}`);

const winnerAcct = await server.loadAccount(winner.publicKey());
const xlmBal = winnerAcct.balances.find((b) => b.asset_type === "native")?.balance;
const usdTrust = winnerAcct.balances.find((b) => b.asset_code === "USD");
const sponsoringAfter = (await server.loadAccount(sponsor.publicKey())).num_sponsoring ?? 0;
console.log(`winner after onboarding: ${xlmBal} XLM, USD trustline balance ${usdTrust?.balance}, ` +
  `subentries ${winnerAcct.subentry_count}, num_sponsored ${winnerAcct.num_sponsored}`);
console.log(`sponsor num_sponsoring: ${sponsoringBefore} -> ${sponsoringAfter} (trustline reserve held by sponsor)`);
if (!usdTrust) throw new Error("winner USD trustline missing after onboarding");
if ((winnerAcct.num_sponsored ?? 0) < 1) throw new Error("winner trustline is not sponsored");

// 3) Winner claims both prizes themselves (one tx, 2 ops, own fee).
const claimTx = await submit(winner,
  locked.map((b) => Operation.claimClaimableBalance({ balanceId: b.id })),
  "winner claims 5 XLM + 25 test USD");
for (const b of locked) {
  console.log(`balance ${b.id}: ${await balanceGone(b.id) ? "claimed (gone from Horizon)" : "STILL PRESENT — unexpected"}`);
  if (!(await balanceGone(b.id))) throw new Error("balance still present after claim");
}
const finalAcct = await server.loadAccount(winner.publicKey());
const finalXlm = finalAcct.balances.find((b) => b.asset_type === "native")?.balance;
const finalUsd = finalAcct.balances.find((b) => b.asset_code === "USD")?.balance;
console.log(`winner final: ${finalXlm} XLM, ${finalUsd} test USD (demo asset, no value)`);

console.log("\nSUMMARY " + JSON.stringify({
  sponsor: sponsor.publicKey(), winner: winner.publicKey(),
  winnerExistedBefore: false, asset: assetSpec,
  lockTx: lockTx.hash, onboardTx: onboardTx.hash, claimTx: claimTx.hash,
  balanceIds: locked.map((b) => b.id),
  onboardingOps: ops.map((o) => o.type),
  startingBalance: prepared.onboarding.startingBalance,
  reserves: prepared.onboarding.reserves,
  winnerAfterOnboarding: {
    xlm: xlmBal, usdTrustlineBalance: usdTrust.balance,
    subentries: winnerAcct.subentry_count, numSponsored: winnerAcct.num_sponsored,
  },
  sponsorNumSponsoring: { before: sponsoringBefore, after: sponsoringAfter },
  winnerFinal: { xlm: finalXlm, testUsd: finalUsd },
}, null, 2));
