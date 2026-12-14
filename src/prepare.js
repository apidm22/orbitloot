// Build an UNSIGNED quest-lock transaction for an agent/bot caller.
// The sponsor signs it themselves (Freighter / Stellar Lab) — OrbitLoot
// never sees a sponsor secret. Testnet passphrase only, by construction.
import {
  Account, Asset, Claimant, Memo, Networks, Operation, TransactionBuilder,
} from "@stellar/stellar-sdk";
import { sdkAsset, sdkClaimants } from "./quest.js";
import {
  normalizePrepareRequest, questSummary, sponsorBoardLink, NETWORK,
} from "./agent.js";

export const PREPARE_FEE_STROOPS = "1000"; // 0.0001 XLM, generous for 1 op
export const PREPARE_TIMEOUT_SEC = 900; // sponsor has 15 min to sign+submit

/**
 * quest: validateQuest() output; sequence: sponsor's current Horizon
 * sequence (string). Returns unsigned XDR — signatures array is empty.
 */
export function buildUnsignedLockXdr(quest, { sequence, timeoutSec = PREPARE_TIMEOUT_SEC } = {}) {
  if (sequence === undefined || sequence === null || !/^\d+$/.test(String(sequence))) {
    throw new Error("sponsor account sequence required (load the sponsor account from Horizon first)");
  }
  const tx = new TransactionBuilder(new Account(quest.sponsor, String(sequence)), {
    fee: PREPARE_FEE_STROOPS, networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.createClaimableBalance({
      asset: sdkAsset(Asset, quest.asset), amount: quest.amount,
      claimants: sdkClaimants(Claimant, quest),
    }))
    .addMemo(Memo.text("OrbitLoot quest"))
    .setTimeout(timeoutSec)
    .build();
  return tx.toXDR();
}

/**
 * Full prepare: validate -> build unsigned XDR -> summary + links.
 * `loadSequence(sponsor)` is injected (Horizon in serve.mjs, stub in
 * tests) so this stays testable offline. The claim deep link cannot
 * exist yet — the balance id is minted by the lock tx itself — so we
 * return the sponsor board link + the claim-link template, honestly.
 */
export async function prepareQuest(body, { loadSequence, nowUnix } = {}) {
  const { quest, baseUrl } = normalizePrepareRequest(body, nowUnix);
  if (typeof loadSequence !== "function") throw new Error("loadSequence is required");
  const sequence = await loadSequence(quest.sponsor);
  const unsignedXdr = buildUnsignedLockXdr(quest, { sequence });
  return {
    ok: true, network: NETWORK, unsigned: true, unsignedXdr,
    quest: {
      sponsor: quest.sponsor, winner: quest.winner, amount: quest.amount,
      asset: quest.asset.native ? "XLM" : `${quest.asset.code}:${quest.asset.issuer}`,
      expiresAtUnix: quest.expiresAtUnix,
      expiresAt: new Date(quest.expiresAtUnix * 1000).toISOString(),
    },
    summary: questSummary(quest),
    signInstructions:
      "Sponsor signs unsignedXdr in Freighter (testnet) or Stellar Lab and submits it " +
      `within ${PREPARE_TIMEOUT_SEC / 60} minutes. OrbitLoot never holds the sponsor key. ` +
      "After the lock lands, GET /api/quests?sponsor=<sponsor> lists it with its claim link.",
    links: {
      sponsorBoard: sponsorBoardLink(baseUrl, quest.sponsor),
      claimTemplate: `${baseUrl}?balance={balanceId}`,
    },
  };
}
