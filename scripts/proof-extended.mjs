// OrbitLoot extended testnet proofs (v0.4):
//   node scripts/proof-extended.mjs asset   issued-asset (test USD) lock+claim
//   node scripts/proof-extended.mjs batch   multi-winner lock in ONE tx
//   node scripts/proof-extended.mjs demo    fresh unclaimed demo quest
//                                           (winner-claimable until 15 Jan 2027)
//   node scripts/proof-extended.mjs all     all three
// The test USD is a throwaway testnet asset issued by a Friendbot-funded
// account in .wallet/ — it has NO value and is NOT real USDC. It proves
// the stablecoin path (trustlines + issued-asset claimable balance) that
// a mainnet deployment would point at a real stablecoin issuer.
// Testnet only; secrets only in .wallet/ (mode 600), never printed.
import { Operation, Asset, Claimant } from "@stellar/stellar-sdk";
import {
  validateQuest, validateBatch, questFromBalance, sdkClaimants, sdkAsset,
} from "../src/quest.js";
import {
  server, loadOrCreate, ensureFunded, submit, claimantBalanceIds, newBalances, balanceGone,
} from "./lib.mjs";

const mode = process.argv[2] || "all";
const now = () => Math.floor(Date.now() / 1000);
const sponsor = loadOrCreate("sponsor");
const winner = loadOrCreate("winner");
await ensureFunded(sponsor, "sponsor");
await ensureFunded(winner, "winner");
const summary = {};

async function hasTrustline(kp, asset) {
  const acct = await server.loadAccount(kp.publicKey());
  return acct.balances.some(
    (b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer);
}

if (mode === "asset" || mode === "all") {
  console.log("\n=== issued-asset (test USD) quest ===");
  const issuer = loadOrCreate("issuer");
  await ensureFunded(issuer, "issuer (throwaway test USD issuer)");
  const assetSpec = `USD:${issuer.publicKey()}`;
  const usd = new Asset("USD", issuer.publicKey());
  for (const [kp, label] of [[sponsor, "sponsor"], [winner, "winner"]]) {
    if (!(await hasTrustline(kp, usd))) {
      await submit(kp, [Operation.changeTrust({ asset: usd })], `${label} opens USD trustline`);
    } else console.log(`${label}: USD trustline already open`);
  }
  await submit(issuer,
    [Operation.payment({ destination: sponsor.publicKey(), asset: usd, amount: "100" })],
    "issuer pays sponsor 100 test USD (demo asset, no value)");

  const quest = validateQuest({
    amount: "25", asset: assetSpec, winner: winner.publicKey(),
    sponsor: sponsor.publicKey(), expiresAtUnix: now() + 3600, nowUnix: now(),
  });
  const pre = await claimantBalanceIds(winner.publicKey());
  const lockTx = await submit(sponsor, [Operation.createClaimableBalance({
    asset: sdkAsset(Asset, quest.asset), amount: quest.amount,
    claimants: sdkClaimants(Claimant, quest),
  })], "lock quest reward (25 test USD claimable balance)");
  const [balance] = await newBalances(winner.publicKey(), sponsor.publicKey(), pre);
  if (!balance) throw new Error("USD claimable balance not found after lock");
  const view = questFromBalance(balance, now());
  console.log(`balance ${balance.id}: ${view.state}, ${view.amount} ${view.asset}`);
  if (view.state !== "claimable-by-winner") throw new Error(`unexpected state ${view.state}`);
  const claimTx = await submit(winner,
    [Operation.claimClaimableBalance({ balanceId: balance.id })],
    "winner claims 25 test USD");
  console.log(`after claim: ${await balanceGone(balance.id) ? "claimed (gone from Horizon)" : "STILL PRESENT — unexpected"}`);
  const acct = await server.loadAccount(winner.publicKey());
  const usdBal = acct.balances.find((b) => b.asset_code === "USD");
  console.log(`winner test USD balance now: ${usdBal?.balance} (demo asset, no value)`);
  summary.asset = {
    issuer: issuer.publicKey(), asset: assetSpec, balanceId: balance.id,
    lockTx: lockTx.hash, claimTx: claimTx.hash,
  };
}

if (mode === "batch" || mode === "all") {
  console.log("\n=== batch multi-winner lock (one transaction) ===");
  const winner2 = loadOrCreate("winner2");
  await ensureFunded(winner2, "winner2");
  const batch = validateBatch({
    prizes: [
      { winner: winner.publicKey(), amount: "2" },
      { winner: winner2.publicKey(), amount: "3" },
    ],
    sponsor: sponsor.publicKey(), expiresAtUnix: now() + 3600, nowUnix: now(),
  });
  const pre1 = await claimantBalanceIds(winner.publicKey());
  const pre2 = await claimantBalanceIds(winner2.publicKey());
  const lockTx = await submit(sponsor, batch.quests.map((q) =>
    Operation.createClaimableBalance({
      asset: sdkAsset(Asset, q.asset), amount: q.amount,
      claimants: sdkClaimants(Claimant, q),
    })), `batch lock ${batch.quests.length} prizes (${batch.total} XLM) in ONE tx`);
  // Verify on Horizon that the lock tx really carried 2 operations.
  const opsRes = await fetch(
    `https://horizon-testnet.stellar.org/transactions/${lockTx.hash}/operations`);
  const ops = (await opsRes.json())._embedded.records;
  console.log(`lock tx operations on Horizon: ${ops.length} (${ops.map((o) => o.type).join(", ")})`);
  if (ops.length !== 2) throw new Error("batch tx does not have 2 operations");
  const [b1] = await newBalances(winner.publicKey(), sponsor.publicKey(), pre1);
  const [b2] = await newBalances(winner2.publicKey(), sponsor.publicKey(), pre2);
  if (!b1 || !b2) throw new Error("batch balances not found after lock");
  console.log(`balances: winner ${b1.id} (${b1.amount} XLM), winner2 ${b2.id} (${b2.amount} XLM)`);
  const claim1 = await submit(winner,
    [Operation.claimClaimableBalance({ balanceId: b1.id })], "winner claims batch prize");
  const claim2 = await submit(winner2,
    [Operation.claimClaimableBalance({ balanceId: b2.id })], "winner2 claims batch prize");
  console.log(`after claims: b1 ${await balanceGone(b1.id) ? "gone" : "PRESENT"}, b2 ${await balanceGone(b2.id) ? "gone" : "PRESENT"}`);
  summary.batch = {
    lockTx: lockTx.hash, operations: ops.length,
    balances: [b1.id, b2.id], claimTxs: [claim1.hash, claim2.hash],
    winners: [winner.publicKey(), winner2.publicKey()],
  };
}

if (mode === "demo" || mode === "all") {
  console.log("\n=== fresh unclaimed demo quest (claimable until 15 Jan 2027) ===");
  const expiresAtUnix = Math.floor(Date.parse("2027-01-15T00:00:00Z") / 1000);
  const quest = validateQuest({
    amountXlm: "5", winner: winner.publicKey(), sponsor: sponsor.publicKey(),
    expiresAtUnix, nowUnix: now(),
  });
  const pre = await claimantBalanceIds(winner.publicKey());
  const lockTx = await submit(sponsor, [Operation.createClaimableBalance({
    asset: Asset.native(), amount: quest.amount, claimants: sdkClaimants(Claimant, quest),
  })], "lock fresh demo quest (5 XLM, unclaimed, expires 15 Jan 2027)");
  const [balance] = await newBalances(winner.publicKey(), sponsor.publicKey(), pre);
  if (!balance) throw new Error("demo balance not found after lock");
  const view = questFromBalance(balance, now());
  console.log(`demo balance ${balance.id}: ${view.state} until ${new Date(view.expiresAtUnix * 1000).toISOString()}`);
  summary.demo = {
    balanceId: balance.id, lockTx: lockTx.hash,
    sponsor: sponsor.publicKey(), winner: winner.publicKey(),
    expiresAt: "2027-01-15T00:00:00Z", state: view.state,
  };
}

console.log("\nSUMMARY " + JSON.stringify(summary, null, 2));
