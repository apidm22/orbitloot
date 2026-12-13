// Server-signed win attestation (see attestationPayload in quest.js).
// The attester is a throwaway TESTNET keypair in .wallet/attester.json
// (mode 600, gitignored). Its secret is never printed or sent anywhere;
// only the public key and signatures leave the server.
//
// Hardening (v0.4, after mock-judge exploit: POST score=99 got signed):
//  - score must be plausible for the game/level (quest.js caps)
//  - attestation is bound to winner + optional lock/balance id
//  - one-time nonce: issued nonces are registered server-side; the lock
//    flow verifies AND consumes, replay is rejected. The registry is
//    in-memory — a server restart invalidates outstanding attestations
//    (fail-closed: players just re-request one). That is deliberate for
//    this demo; production would persist nonces.
//  - attestations expire after ATTESTATION_TTL_SEC (15 min)
//  - verification requires OUR attester key, not any self-signed key
import { Keypair } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  attestationPayload, parseAttestationPayload, attestationFresh, ATTESTATION_TTL_SEC,
} from "./quest.js";

export function loadOrCreateAttester(walletDir = new URL("../.wallet/", import.meta.url)) {
  mkdirSync(walletDir, { recursive: true });
  const path = new URL("attester.json", walletDir);
  if (existsSync(path)) {
    return Keypair.fromSecret(JSON.parse(readFileSync(path, "utf8")).secret);
  }
  const kp = Keypair.random();
  writeFileSync(path, JSON.stringify({ publicKey: kp.publicKey(), secret: kp.secret() }), { mode: 0o600 });
  chmodSync(path, 0o600);
  return kp;
}

export class AttestationService {
  constructor(keypair, { ttlSec = ATTESTATION_TTL_SEC } = {}) {
    this.keypair = keypair;
    this.ttlSec = ttlSec;
    this.issued = new Map(); // nonce -> { winner, bind, issuedAtUnix, consumed }
  }
  get attester() { return this.keypair.publicKey(); }

  #prune(nowUnix) {
    for (const [nonce, rec] of this.issued) {
      if (nowUnix - rec.issuedAtUnix > this.ttlSec + 60) this.issued.delete(nonce);
    }
  }

  /** Sign a win. Throws if score is losing OR implausibly high, winner
   *  address checksum is bad, or bind is malformed. `bind` optionally
   *  ties the attestation to a lock intent id / balance id. */
  sign({ game, level, score, winner, bind }, nowUnix = Math.floor(Date.now() / 1000)) {
    this.#prune(nowUnix);
    const nonce = randomBytes(12).toString("hex");
    const payload = attestationPayload({ game, level, score, winner, issuedAtUnix: nowUnix, nonce, bind });
    const fields = parseAttestationPayload(payload);
    // keypair.sign returns a Uint8Array — Buffer.from() first, or
    // .toString("base64") silently produces comma-separated numbers.
    const signature = Buffer.from(this.keypair.sign(Buffer.from(payload, "utf8"))).toString("base64");
    this.issued.set(nonce, { winner, bind: fields.bind, issuedAtUnix: nowUnix, consumed: false });
    return {
      payload, signature, attester: this.attester, issuedAtUnix: nowUnix,
      expiresAtUnix: nowUnix + this.ttlSec, nonce, bind: fields.bind,
    };
  }

  /**
   * Verify an attestation. With consume:true (the lock flow) the nonce is
   * burned on success — replaying the same attestation then fails.
   * expectedWinner / expectedBind, when given, must match the payload.
   * Returns { valid, reason?, fields? } — never throws.
   */
  verify({ payload, signature, attester, consume = false, expectedWinner, expectedBind },
         nowUnix = Math.floor(Date.now() / 1000)) {
    const fail = (reason) => ({ valid: false, reason });
    try {
      this.#prune(nowUnix);
      if (attester !== this.attester) return fail("unknown attester");
      const fields = parseAttestationPayload(payload);
      if (!fields) return fail("malformed or implausible attestation payload");
      const sigOk = Keypair.fromPublicKey(attester).verify(
        Buffer.from(payload, "utf8"), Buffer.from(String(signature || ""), "base64"));
      if (!sigOk) return fail("bad signature");
      if (!attestationFresh(fields, nowUnix, this.ttlSec)) return fail("attestation expired");
      if (expectedWinner && fields.winner !== expectedWinner) return fail("winner mismatch");
      if (expectedBind && fields.bind !== expectedBind) return fail("lock binding mismatch");
      const rec = this.issued.get(fields.nonce);
      if (!rec) return fail("unknown nonce (not issued by this server, or expired)");
      if (rec.consumed) return fail("nonce already consumed (replay rejected)");
      if (rec.winner !== fields.winner || rec.bind !== fields.bind) return fail("nonce record mismatch");
      if (consume) rec.consumed = true;
      return { valid: true, consumed: Boolean(consume), fields };
    } catch {
      return fail("verification error");
    }
  }
}

// Back-compat thin wrappers (used by tests / simple callers). NOTE: these
// use a throwaway service per call, so they do NOT provide replay
// protection — the server uses a long-lived AttestationService.
export function signWinAttestation(keypair, args) {
  return new AttestationService(keypair).sign(args);
}
export function verifyWinAttestation({ payload, signature, attester }) {
  try {
    const fields = parseAttestationPayload(payload);
    if (!fields) return false;
    return Keypair.fromPublicKey(attester).verify(
      Buffer.from(payload, "utf8"), Buffer.from(String(signature || ""), "base64"));
  } catch {
    return false;
  }
}
