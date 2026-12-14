// Shared helpers for the testnet proof scripts. Secrets live ONLY in
// .wallet/*.json (mode 600, gitignored), never printed. Testnet only.
import { Keypair, Horizon, TransactionBuilder, Networks } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";

export const HORIZON = "https://horizon-testnet.stellar.org";
export const server = new Horizon.Server(HORIZON);
export const explorerTx = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;

export function loadOrCreate(name) {
  mkdirSync(new URL("../.wallet/", import.meta.url), { recursive: true });
  const path = new URL(`../.wallet/${name}.json`, import.meta.url);
  if (existsSync(path)) {
    return Keypair.fromSecret(JSON.parse(readFileSync(path, "utf8")).secret);
  }
  const kp = Keypair.random();
  writeFileSync(path, JSON.stringify({ publicKey: kp.publicKey(), secret: kp.secret() }), { mode: 0o600 });
  chmodSync(path, 0o600);
  return kp;
}

export async function ensureFunded(kp, label) {
  try {
    await server.loadAccount(kp.publicKey());
    console.log(`${label}: already funded ${kp.publicKey()}`);
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`Friendbot failed for ${label}: HTTP ${res.status}`);
    console.log(`${label}: funded via Friendbot ${kp.publicKey()}`);
  }
}

/** Build, sign and submit a tx with 1..n operations. Direct Horizon POST
 *  (SDK submit timed out via this network path; a POST timeout is not a
 *  failure — callers verify state on-chain before any retry). */
export async function submit(kp, ops, memo) {
  const account = await server.loadAccount(kp.publicKey());
  let builder = new TransactionBuilder(account, {
    fee: String(1000 * ops.length), networkPassphrase: Networks.TESTNET,
  });
  for (const op of ops) builder = builder.addOperation(op);
  const tx = builder.setTimeout(120).build();
  tx.sign(kp);
  return submitSigned(tx, memo);
}

/** Submit an already-built, already-signed transaction (e.g. an
 *  unsigned XDR from src/prepare.js signed by its required signers). */
export async function submitSigned(tx, memo) {
  const resp = await fetch(`${HORIZON}/transactions`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ tx: tx.toXDR() }),
  });
  const result = await resp.json();
  if (!resp.ok || !result.successful) {
    throw new Error(`submit failed HTTP ${resp.status}: ${JSON.stringify(result).slice(0, 400)}`);
  }
  console.log(`${memo}: tx ${result.hash}`);
  console.log(`  ${explorerTx(result.hash)}`);
  return result;
}

export async function claimantBalanceIds(address) {
  const r = await fetch(`${HORIZON}/claimable_balances?claimant=${address}&limit=50&order=desc`);
  if (!r.ok) throw new Error(`Horizon claimant query failed: HTTP ${r.status}`);
  return new Set((await r.json())._embedded.records.map((rec) => rec.id));
}

/** New claimable balances for `winner` from `sponsor` that weren't in `preExisting`. */
export async function newBalances(winnerAddr, sponsorAddr, preExisting) {
  const r = await fetch(`${HORIZON}/claimable_balances?claimant=${winnerAddr}&limit=50&order=desc`);
  if (!r.ok) throw new Error(`Horizon claimant query failed: HTTP ${r.status}`);
  return (await r.json())._embedded.records.filter(
    (rec) => rec.sponsor === sponsorAddr && !preExisting.has(rec.id));
}

export async function balanceGone(id) {
  const r = await fetch(`${HORIZON}/claimable_balances/${id}`);
  return r.status === 404;
}
