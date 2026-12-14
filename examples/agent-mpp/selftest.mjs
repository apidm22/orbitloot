// Offline selftest (no network): validation, unsigned-XDR shape, and that an
// unpaid request gets a 402 MPP challenge — never the service for free.
import assert from "node:assert/strict";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildUnsignedLockXdr, validatePrepare } from "./lib.mjs";
import { createHandler } from "./server.mjs";

const sponsor = Keypair.random().publicKey();
const winner = Keypair.random().publicKey();
const quest = validatePrepare({ sponsor, winner, amount: "5", expiryDays: 7 });
assert.equal(quest.amount, "5");
assert.throws(() => validatePrepare({ sponsor, winner: sponsor, amount: "5" }), /must differ/);
assert.throws(() => validatePrepare({ sponsor: "GAAA", winner, amount: "5" }), /checksum/);
assert.throws(() => validatePrepare({ sponsor, winner, amount: "0" }), /amount/);
assert.throws(() => validatePrepare({ sponsor, winner, amount: "101" }), /amount/);

const xdr = buildUnsignedLockXdr(quest, "12345");
const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
assert.equal(tx.operations.length, 1);
assert.equal(tx.operations[0].type, "createClaimableBalance");
assert.equal(tx.operations[0].claimants.length, 2);
assert.equal(tx.signatures.length, 0, "prepared XDR must be unsigned");

const handler = createHandler({
  recipient: Keypair.random().publicKey(),
  secretKey: "selftest-secret-not-a-real-key-0123456789",
  loadSequenceFn: async () => { throw new Error("must not be called before payment"); },
});
const unpaid = await handler(new Request("http://localhost/api/agent/quest-prepare", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ sponsor, winner, amount: "5" }),
}));
assert.equal(unpaid.status, 402, "unpaid request must be challenged, not served");
const challenge = unpaid.headers.get("www-authenticate") ?? "";
assert.match(challenge, /stellar/i);
assert.ok(!(await unpaid.text()).includes("unsignedXdr"));

const bad = await handler(new Request("http://localhost/api/agent/quest-prepare", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ sponsor, winner: sponsor, amount: "5" }),
}));
assert.equal(bad.status, 400, "invalid quest rejected before any charge");

console.log("agent-mpp selftest: all offline checks passed");
