// Winner-onboarding tests (v0.9): pure plan validation, reserve maths,
// unsigned XDR shape (decoded with the real SDK), prepare guard rails.
// Offline — Horizon is stubbed; the live proof is scripts/proof-onboard.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TransactionBuilder, Networks } from "@stellar/stellar-sdk";
import {
  validateOnboarding, normalizeOnboardingRequest,
  ACCOUNT_MIN_XLM, TRUSTLINE_RESERVE_XLM,
} from "../src/onboard.js";
import { buildUnsignedOnboardingXdr, prepareOnboarding } from "../src/prepare.js";

// Checksum-valid testnet-style addresses (same fixtures as agent tests).
const S = "GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR";

test("native onboarding: create_account only, sponsor signs alone, 1.01 XLM", async () => {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const winner = Keypair.random().publicKey();
  const plan = validateOnboarding({ sponsor: S, winner });
  assert.equal(plan.startingBalance, "1.0100000");
  assert.equal(plan.reserves.accountReserveXlm, ACCOUNT_MIN_XLM.toFixed(7));
  assert.equal(plan.reserves.trustlineReserveXlm, "0.0000000");
  assert.equal(plan.reserves.sponsorOutlayXlm, "1.0100000");
  assert.deepEqual(plan.operations.map((o) => o.type), ["create_account"]);
  assert.deepEqual(plan.signers, [S]);
  assert.match(plan.summary, /Sponsor signs alone/);
});

test("issued-asset onboarding: sponsored trustline, winner co-signs, reserve on sponsor", async () => {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const winner = Keypair.random().publicKey();
  const issuer = Keypair.random().publicKey();
  const plan = validateOnboarding({ sponsor: S, winner, asset: `USD:${issuer}` });
  // Sponsorship saving: starting balance does NOT include the 0.5
  // trustline reserve — the sponsor holds it instead.
  assert.equal(plan.startingBalance, "1.0100000");
  assert.equal(plan.reserves.trustlineReserveXlm, TRUSTLINE_RESERVE_XLM.toFixed(7));
  assert.match(plan.reserves.trustlineReservePaidBy, /sponsor \(sponsored/);
  assert.equal(plan.reserves.sponsorOutlayXlm, "1.5100000");
  assert.deepEqual(plan.operations.map((o) => o.type), [
    "create_account", "begin_sponsoring_future_reserves",
    "change_trust", "end_sponsoring_future_reserves",
  ]);
  assert.equal(plan.operations[2].source, winner);
  assert.equal(plan.operations[3].source, winner);
  assert.deepEqual(plan.signers, [S, winner]);
  assert.match(plan.summary, /Sponsor AND winner must sign/);
});

test("onboarding validation rejects bad input", async () => {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const winner = Keypair.random().publicKey();
  assert.throws(() => validateOnboarding({ sponsor: S, winner: S }), /must differ/);
  assert.throws(() => validateOnboarding({ sponsor: S, winner: "GAXLEDY6" }), /checksum/);
  assert.throws(() => validateOnboarding({ sponsor: "nope", winner }), /checksum/);
  assert.throws(
    () => validateOnboarding({ sponsor: S, winner, startingBalanceXlm: 1.0 }),
    /at least 1\.0001/);
  assert.throws(
    () => validateOnboarding({ sponsor: S, winner, startingBalanceXlm: 0.5 }),
    /at least/);
  assert.throws(
    () => validateOnboarding({ sponsor: S, winner, startingBalanceXlm: 11 }),
    /demo cap/);
  assert.throws(
    () => validateOnboarding({ sponsor: S, winner, asset: "USD:GAXLEDY6" }),
    /asset/);
  assert.throws(() => normalizeOnboardingRequest(null), /JSON object/);
  const ok = normalizeOnboardingRequest(
    { sponsor: ` ${S} `, winner, startingBalanceXlm: "2" });
  assert.equal(ok.startingBalance, "2.0000000");
});

test("unsigned onboarding XDR decodes to the exact sponsored flow, zero signatures", async () => {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const winner = Keypair.random().publicKey();
  const issuer = Keypair.random().publicKey();
  const plan = validateOnboarding({ sponsor: S, winner, asset: `USD:${issuer}` });
  const xdr = buildUnsignedOnboardingXdr(plan, { sequence: "12345" });
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  assert.equal(tx.signatures.length, 0);
  assert.equal(tx.source, S);
  assert.deepEqual(tx.operations.map((o) => o.type), [
    "createAccount", "beginSponsoringFutureReserves",
    "changeTrust", "endSponsoringFutureReserves",
  ]);
  assert.equal(tx.operations[0].destination, winner);
  assert.equal(tx.operations[0].startingBalance, "1.0100000");
  assert.equal(tx.operations[1].sponsoredId, winner);
  assert.equal(tx.operations[2].source, winner);
  assert.equal(tx.operations[2].line.code, "USD");
  assert.equal(tx.operations[2].line.issuer, issuer);
  assert.equal(tx.operations[3].source, winner);
  assert.throws(() => buildUnsignedOnboardingXdr(plan, {}), /sequence required/);
});

test("prepareOnboarding: unsigned XDR + co-sign instructions; existing winner refused", async () => {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const winner = Keypair.random().publicKey();
  const issuer = Keypair.random().publicKey();
  const prepared = await prepareOnboarding(
    { sponsor: S, winner, asset: `USD:${issuer}` },
    { loadSequence: async () => "999", winnerAccountExists: async () => false });
  assert.equal(prepared.unsigned, true);
  assert.equal(prepared.network, "testnet");
  assert.deepEqual(prepared.onboarding.signers, [S, winner]);
  assert.match(prepared.signInstructions, /Sponsor AND winner both sign/);
  assert.match(prepared.summary, /Onboard brand-new winner/);
  const tx = TransactionBuilder.fromXDR(prepared.unsignedXdr, Networks.TESTNET);
  assert.equal(tx.signatures.length, 0);
  assert.equal(tx.operations.length, 4);
  await assert.rejects(
    prepareOnboarding({ sponsor: S, winner },
      { loadSequence: async () => "999", winnerAccountExists: async () => true }),
    /already exists/);
  const native = await prepareOnboarding({ sponsor: S, winner },
    { loadSequence: async () => "999" });
  assert.deepEqual(native.onboarding.signers, [S]);
  assert.match(native.signInstructions, /Sponsor signs/);
});
