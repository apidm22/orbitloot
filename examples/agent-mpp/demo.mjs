// One-command end-to-end demo (testnet): Friendbot-fund throwaway agent /
// platform / winner keys, start the MPP-gated server, agent pays 0.01 XLM
// via MPP charge, receives the prepared unsigned quest-lock XDR.
// The prize itself is NOT locked here — the sponsor would sign unsignedXdr.
import { ensureFunded, loadOrCreateKeypair, loadOrCreateMppSecret } from "./lib.mjs";
import { startServer } from "./server.mjs";
import { payAndPrepare } from "./client.mjs";

const agent = loadOrCreateKeypair("agent");
const platform = loadOrCreateKeypair("platform");
const winner = loadOrCreateKeypair("winner");
await ensureFunded(agent, "agent (sponsor)");
await ensureFunded(platform, "platform (fee recipient)");
await ensureFunded(winner, "winner");

const { server, url } = await startServer(
  { recipient: platform.publicKey(), secretKey: loadOrCreateMppSecret() });
try {
  console.log(`server: ${url} — agent POSTs quest-prepare, gets 402, pays MPP charge, retries`);
  // Soroban RPC can lag Horizon/Friendbot by a few ledgers; "Account not
  // found" fails while building the payment, before any broadcast, so
  // retrying that specific error cannot double-pay.
  let out;
  for (let attempt = 1; ; attempt++) {
    try {
      out = await payAndPrepare({ baseUrl: url, agent, winner: winner.publicKey() });
      break;
    } catch (e) {
      if (!/Account not found/.test(e.message) || attempt >= 8) throw e;
      console.log(`Soroban RPC not caught up yet (attempt ${attempt}), waiting 5s…`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  const { body, paidTxHash, receipt } = out;
  console.log(JSON.stringify({ paidTxHash, receipt, ...body }, null, 2));
  if (paidTxHash) {
    console.log(`MPP fee tx: https://stellar.expert/explorer/testnet/tx/${paidTxHash}`);
  }
} finally {
  server.close();
}
