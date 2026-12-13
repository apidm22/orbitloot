import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { AttestationService, signWinAttestation, verifyWinAttestation } from "../src/attest.js";

const winner = Keypair.random().publicKey();
const other = Keypair.random().publicKey();
const NOW = 1_700_000_000;

test("signed win attestation verifies; tampering fails", () => {
  const server = Keypair.random();
  const att = signWinAttestation(server, { game: "memory-match", level: 2, score: 8, winner });
  assert.equal(att.attester, server.publicKey());
  assert.equal(verifyWinAttestation(att), true);
  // Tampered score / wrong attester / garbage all fail closed.
  assert.equal(verifyWinAttestation({ ...att, payload: att.payload.replace("score=8", "score=99") }), false);
  assert.equal(verifyWinAttestation({ ...att, payload: att.payload.replace(winner, other) }), false);
  assert.equal(verifyWinAttestation({ ...att, attester: Keypair.random().publicKey() }), false);
  assert.equal(verifyWinAttestation({ payload: "junk", signature: "AAAA", attester: att.attester }), false);
});

test("server refuses losing AND implausible scores (exploit regression)", () => {
  const svc = new AttestationService(Keypair.random());
  assert.throws(() => svc.sign({ game: "star-catch", level: 3, score: 12, winner }, NOW));
  // The mock-judge exploit, verbatim: score 99 must be refused.
  assert.throws(() => svc.sign({ game: "star-catch", level: 1, score: 99, winner }, NOW), /plausible maximum/);
  assert.throws(() => svc.sign({ game: "memory-match", level: 1, score: 99, winner }, NOW), /plausible maximum/);
  assert.throws(() => svc.sign({ game: "star-catch", level: 1, score: 12, winner: "G" + "A".repeat(55) }, NOW), /checksum/);
});

test("one-time nonce: verify is check-only, consume burns, replay rejected", () => {
  const svc = new AttestationService(Keypair.random());
  const att = svc.sign({ game: "star-catch", level: 1, score: 12, winner, bind: "lock-1" }, NOW);
  assert.equal(svc.verify(att, NOW + 10).valid, true);
  assert.equal(svc.verify(att, NOW + 20).valid, true); // check-only, not burned
  const consumed = svc.verify({ ...att, consume: true, expectedWinner: winner, expectedBind: "lock-1" }, NOW + 30);
  assert.equal(consumed.valid, true);
  assert.equal(consumed.consumed, true);
  const replay = svc.verify({ ...att, consume: true }, NOW + 40);
  assert.equal(replay.valid, false);
  assert.match(replay.reason, /replay/);
});

test("binding + winner + attester + expiry all enforced", () => {
  const svc = new AttestationService(Keypair.random());
  const att = svc.sign({ game: "star-catch", level: 1, score: 13, winner, bind: "lock-abc" }, NOW);
  assert.equal(svc.verify({ ...att, expectedBind: "lock-other" }, NOW).valid, false);
  assert.equal(svc.verify({ ...att, expectedWinner: other }, NOW).valid, false);
  // Self-signed by an attacker's key: unknown attester, rejected.
  const forged = new AttestationService(Keypair.random())
    .sign({ game: "star-catch", level: 1, score: 13, winner, bind: "lock-abc" }, NOW);
  assert.equal(svc.verify(forged, NOW).valid, false);
  // Same key, but nonce never issued by THIS service (e.g. after restart).
  const svc2 = new AttestationService(svc.keypair);
  assert.match(svc2.verify(att, NOW).reason, /unknown nonce/);
  // Expired (TTL 900s).
  assert.match(svc.verify(att, NOW + 901).reason, /expired/);
  // Tampered payload with original signature.
  assert.equal(svc.verify({ ...att, payload: att.payload.replace("score=13", "score=14") }, NOW).valid, false);
});
