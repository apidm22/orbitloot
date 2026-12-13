// OrbitLoot testnet proof: fund sponsor+winner via Friendbot, lock a
// quest reward as a time-locked claimable balance, winner claims it.
// Uses the SAME shared logic as the UI/tests (src/quest.js sdkClaimants).
// Testnet only — refuses any other network by construction (testnet
// Horizon + Networks.TESTNET passphrase are hardcoded in lib.mjs).
import { Operation, Asset, Claimant } from "@stellar/stellar-sdk";
import { validateQuest, questFromBalance, sdkClaimants } from "../src/quest.js";
import {
  server, loadOrCreate, ensureFunded, submit, claimantBalanceIds, newBalances, balanceGone,
} from "./lib.mjs";

const sponsor = loadOrCreate("sponsor");
const winner = loadOrCreate("winner");
await ensureFunded(sponsor, "sponsor");
await ensureFunded(winner, "winner");

const nowUnix = Math.floor(Date.now() / 1000);
const quest = validateQuest({
  amountXlm: "5", winner: winner.publicKey(), sponsor: sponsor.publicKey(),
  expiresAtUnix: nowUnix + 3600, nowUnix,
});

// Snapshot existing balances first, so a stale unclaimed balance from an
// earlier run can never be mistaken for the one this run creates.
const preExisting = await claimantBalanceIds(winner.publicKey());

const lockTx = await submit(sponsor, [Operation.createClaimableBalance({
  asset: Asset.native(),
  amount: quest.amount,
  claimants: sdkClaimants(Claimant, quest),
})], "lock quest reward (5 XLM claimable balance)");

const [balance] = await newBalances(winner.publicKey(), sponsor.publicKey(), preExisting);
if (!balance) throw new Error("claimable balance not found on Horizon after lock tx");
console.log(`claimable balance id: ${balance.id}`);
const view = questFromBalance(balance, Math.floor(Date.now() / 1000));
console.log(`quest state before claim: ${view.state} (${view.amount} ${view.asset}, expires ${new Date(view.expiresAtUnix * 1000).toISOString()})`);
if (view.state !== "claimable-by-winner") throw new Error(`unexpected quest state: ${view.state}`);

const claimTx = await submit(winner,
  [Operation.claimClaimableBalance({ balanceId: balance.id })],
  "winner claims quest reward");

// A claimed balance disappears from Horizon — that absence is the proof of payment.
console.log(`quest state after claim: ${await balanceGone(balance.id) ? "claimed (balance gone from Horizon)" : "STILL PRESENT — unexpected"}`);

const acct = await server.loadAccount(winner.publicKey());
console.log(`winner balance now: ${acct.balances.find((b) => b.asset_type === "native").balance} XLM (testnet)`);
console.log(JSON.stringify({ sponsor: sponsor.publicKey(), winner: winner.publicKey(),
  balanceId: balance.id, lockTx: lockTx.hash, claimTx: claimTx.hash }, null, 2));
