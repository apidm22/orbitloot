// Shared helpers for the isolated MPP example. Testnet only, by construction:
// the network passphrase, Horizon URL and XLM SAC address are all testnet
// constants — there is no mainnet switch in this example.
// Secrets live ONLY in .wallet/*.json (mode 600, gitignored), never printed.
import {
  Account, Asset, Claimant, Keypair, Memo, Networks, Operation, StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

// SDK 15.1's Soroban RPC transport is axios, which breaks behind some HTTP
// proxies (it sets a Host header the proxy path rejects, surfacing as a
// misleading "Account not found"). When a proxy is configured in the
// environment, route axios through global fetch instead — same requests,
// transport that honours the proxy. No proxy env = stock SDK behaviour.
// Opt out with ORBITLOOT_MPP_NO_FETCH_ADAPTER=1.
if ((process.env.https_proxy || process.env.HTTPS_PROXY) &&
    !process.env.ORBITLOOT_MPP_NO_FETCH_ADAPTER) {
  const axios = createRequire(import.meta.url)("axios"); // CJS instance the SDK uses
  axios.defaults.adapter = async (config) => {
    const raw = config.headers?.toJSON ? config.headers.toJSON() : config.headers;
    const headers = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      if (v != null && k.toLowerCase() !== "host") headers[k] = String(v);
    }
    const res = await fetch(config.url, {
      method: config.method, headers,
      body: ["GET", "HEAD"].includes((config.method ?? "GET").toUpperCase())
        ? undefined
        : (typeof config.data === "string" ? config.data : JSON.stringify(config.data)),
    });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { data, status: res.status, statusText: res.statusText,
      headers: Object.fromEntries(res.headers), config };
  };
}

export const HORIZON = "https://horizon-testnet.stellar.org";
export const FEE_XLM = "0.01"; // MPP platform fee per quest-prepare call
export const rawFetch = globalThis.fetch.bind(globalThis); // pre-MPP-polyfill fetch

const walletDir = new URL("./.wallet/", import.meta.url);

export function loadOrCreateKeypair(name) {
  mkdirSync(walletDir, { recursive: true, mode: 0o700 });
  const path = new URL(`${name}.json`, walletDir);
  if (existsSync(path)) {
    return Keypair.fromSecret(JSON.parse(readFileSync(path, "utf8")).secret);
  }
  const kp = Keypair.random();
  writeFileSync(path, JSON.stringify({ publicKey: kp.publicKey(), secret: kp.secret() }), { mode: 0o600 });
  chmodSync(path, 0o600);
  return kp;
}

/** HMAC secret the MPP server uses to sign payment challenges. Local only. */
export function loadOrCreateMppSecret() {
  mkdirSync(walletDir, { recursive: true, mode: 0o700 });
  const path = new URL("mpp-secret.json", walletDir);
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")).secret;
  const secret = randomBytes(32).toString("hex");
  writeFileSync(path, JSON.stringify({ secret }), { mode: 0o600 });
  chmodSync(path, 0o600);
  return secret;
}

export async function ensureFunded(kp, label) {
  const res = await rawFetch(`${HORIZON}/accounts/${kp.publicKey()}`);
  if (res.ok) { console.log(`${label}: already funded ${kp.publicKey()}`); return; }
  const fb = await rawFetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!fb.ok) throw new Error(`Friendbot failed for ${label}: HTTP ${fb.status}`);
  console.log(`${label}: funded via Friendbot ${kp.publicKey()}`);
}

export async function loadSequence(address) {
  const res = await rawFetch(`${HORIZON}/accounts/${address}`);
  if (!res.ok) throw new Error(`sponsor account not found on testnet (HTTP ${res.status}) — fund it via Friendbot first`);
  return (await res.json()).sequence;
}

/** Validate a quest-prepare request. Throws with a client-safe message. */
export function validatePrepare(body, nowUnix = Math.floor(Date.now() / 1000)) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("body must be a JSON object {sponsor, winner, amount, expiryDays?}");
  }
  const sponsor = typeof body.sponsor === "string" ? body.sponsor.trim() : "";
  const winner = typeof body.winner === "string" ? body.winner.trim() : "";
  for (const [name, addr] of [["sponsor", sponsor], ["winner", winner]]) {
    if (!StrKey.isValidEd25519PublicKey(addr)) {
      throw new Error(`${name} is not a valid Stellar G-address (checksum)`);
    }
  }
  if (winner === sponsor) throw new Error("winner and sponsor must differ");
  const amount = String(body.amount ?? "");
  if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > 100) {
    throw new Error("amount must be > 0 and <= 100 (testnet demo cap), max 7 decimals");
  }
  const days = body.expiryDays === undefined ? 7 : Number(body.expiryDays);
  if (!Number.isFinite(days) || days <= 0 || days > 30) {
    throw new Error("expiryDays must be > 0 and <= 30");
  }
  return { sponsor, winner, amount, expiresAtUnix: nowUnix + Math.round(days * 86400) };
}

/**
 * Build the UNSIGNED quest-lock transaction (same claimant predicates as the
 * main app: winner claims before expiry, sponsor reclaims after). The sponsor
 * signs it themselves — this service never holds a sponsor key, and the MPP
 * fee does NOT fund the prize; the prize is locked from the sponsor's wallet
 * when they sign and submit this XDR.
 */
export function buildUnsignedLockXdr(quest, sequence) {
  if (!/^\d+$/.test(String(sequence))) throw new Error("sponsor sequence required");
  const tx = new TransactionBuilder(new Account(quest.sponsor, String(sequence)), {
    fee: "1000", networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.createClaimableBalance({
      asset: Asset.native(),
      amount: quest.amount,
      claimants: [
        new Claimant(quest.winner, Claimant.predicateBeforeAbsoluteTime(String(quest.expiresAtUnix))),
        new Claimant(quest.sponsor, Claimant.predicateNot(
          Claimant.predicateBeforeAbsoluteTime(String(quest.expiresAtUnix)))),
      ],
    }))
    .addMemo(Memo.text("OrbitLoot quest"))
    .setTimeout(900)
    .build();
  return tx.toXDR();
}
