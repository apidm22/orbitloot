// Agent client: pays the MPP charge automatically on 402 (pull mode — the
// agent signs the SAC transfer, the server broadcasts it; no facilitator),
// then prints the prepared unsigned quest XDR it received in return.
import { Mppx, stellar } from "@stellar/mpp/charge/client";
import { ensureFunded, loadOrCreateKeypair } from "./lib.mjs";

export async function payAndPrepare({ baseUrl, agent, winner, amount = "5" }) {
  let paidTxHash = null;
  Mppx.create({ // polyfills global fetch: 402 -> sign -> retry, automatically
    methods: [stellar.charge({
      keypair: agent,
      onProgress: (e) => { if (e.type === "paid" || e.type === "confirming") paidTxHash = e.hash; },
    })],
  });
  const res = await fetch(`${baseUrl}/api/agent/quest-prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sponsor: agent.publicKey(), winner, amount, expiryDays: 7 }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`quest-prepare failed HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  // Pull mode: the server broadcast the payment, so the tx hash arrives in
  // the base64url Payment-Receipt header (receipt.reference), not onProgress.
  let receipt = null;
  const receiptHeader = res.headers.get("payment-receipt");
  if (receiptHeader) {
    try { receipt = JSON.parse(Buffer.from(receiptHeader, "base64url").toString("utf8")); }
    catch { /* keep null; body still proves the service was delivered */ }
  }
  return { body, paidTxHash: paidTxHash ?? receipt?.reference ?? null, receipt };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseUrl = process.env.ORBITLOOT_MPP_URL ?? "http://127.0.0.1:4174";
  const agent = loadOrCreateKeypair("agent");
  const winner = loadOrCreateKeypair("winner");
  await ensureFunded(agent, "agent (sponsor)");
  await ensureFunded(winner, "winner");
  const { body, paidTxHash } = await payAndPrepare(
    { baseUrl, agent, winner: winner.publicKey() });
  console.log(JSON.stringify({ paidTxHash, ...body }, null, 2));
}
