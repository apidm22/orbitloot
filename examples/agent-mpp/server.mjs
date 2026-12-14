// OrbitLoot MPP example server: POST /api/agent/quest-prepare is gated by an
// MPP charge of 0.01 testnet XLM (native SAC transfer, pull mode, no external
// facilitator). Paying returns a prepared UNSIGNED quest-lock XDR.
// The fee is a platform fee for the prepare service — it does not fund the
// prize. The sponsor still signs the lock XDR from their own wallet.
import { createServer } from "node:http";
import { Mppx, stellar, Store } from "@stellar/mpp/charge/server";
import { XLM_SAC_TESTNET } from "@stellar/mpp";
import {
  FEE_XLM, buildUnsignedLockXdr, loadOrCreateKeypair, loadOrCreateMppSecret,
  loadSequence, validatePrepare,
} from "./lib.mjs";

export function createHandler({ recipient, secretKey, loadSequenceFn = loadSequence }) {
  const mppx = Mppx.create({
    secretKey,
    methods: [stellar.charge({
      recipient,
      currency: XLM_SAC_TESTNET,
      network: "stellar:testnet",
      store: Store.memory(), // replay protection; single-process example only
    })],
  });

  return async function handler(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/health") {
      return Response.json({ ok: true, service: "orbitloot-agent-mpp-example",
        network: "testnet", feeXlm: FEE_XLM, recipient });
    }
    if (request.method !== "POST" || url.pathname !== "/api/agent/quest-prepare") {
      return Response.json({ error: "POST /api/agent/quest-prepare {sponsor, winner, amount, expiryDays?}" },
        { status: 404 });
    }
    // Validate BEFORE charging: a malformed quest must never cost the agent.
    let quest;
    try {
      quest = validatePrepare(await request.clone().json());
    } catch (e) {
      return Response.json({ error: e.message }, { status: 400 });
    }
    const result = await mppx.charge({
      amount: FEE_XLM,
      description: "OrbitLoot quest-prepare platform fee (testnet XLM; does not fund the prize)",
    })(request);
    if (result.status === 402) return result.challenge;

    const sequence = await loadSequenceFn(quest.sponsor);
    return result.withReceipt(Response.json({
      ok: true,
      network: "testnet",
      fee: { amountXlm: FEE_XLM, asset: "XLM (native SAC)", recipient,
        note: "platform fee only — the prize is locked from the sponsor wallet when they sign unsignedXdr" },
      quest: { ...quest, asset: "XLM",
        expiresAt: new Date(quest.expiresAtUnix * 1000).toISOString() },
      unsigned: true,
      unsignedXdr: buildUnsignedLockXdr(quest, sequence),
      signInstructions: "Sponsor signs unsignedXdr in Freighter (testnet) or Stellar Lab and submits " +
        "within 15 minutes. OrbitLoot never holds the sponsor key.",
    }));
  };
}

export function startServer({ recipient, secretKey, port = 0 }) {
  const handler = createHandler({ recipient, secretKey });
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers: req.headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
      });
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(e?.message ?? e) }));
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () =>
    resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const platform = loadOrCreateKeypair("platform");
  const port = Number(process.env.PORT ?? 4174);
  const { url } = await startServer({
    recipient: platform.publicKey(), secretKey: loadOrCreateMppSecret(), port });
  console.log(`OrbitLoot MPP example server at ${url} (testnet, fee ${FEE_XLM} XLM)`);
  console.log(`Fee recipient (platform): ${platform.publicKey()}`);
}
