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
import { normalizeOnboardingRequest } from "./onboard.js";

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

/**
 * Build an UNSIGNED winner-onboarding transaction (v0.9): sponsor
 * creates the brand-new winner's account with a minimal starting
 * balance and, for an issued asset, sponsors the winner's trustline
 * reserve (begin_sponsoring / change_trust / end_sponsoring). The
 * winner must co-sign when a trustline is sponsored (those ops are
 * sourced from the winner); native-only onboarding is sponsor-only.
 * plan: validateOnboarding() output; sequence: sponsor's sequence.
 */
export function buildUnsignedOnboardingXdr(plan, { sequence, timeoutSec = PREPARE_TIMEOUT_SEC } = {}) {
  if (sequence === undefined || sequence === null || !/^\d+$/.test(String(sequence))) {
    throw new Error("sponsor account sequence required (load the sponsor account from Horizon first)");
  }
  let builder = new TransactionBuilder(new Account(plan.sponsor, String(sequence)), {
    fee: String(1000 * plan.operations.length), networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.createAccount({
    destination: plan.winner, startingBalance: plan.startingBalance,
  }));
  if (!plan.asset.native) {
    builder = builder
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: plan.winner }))
      .addOperation(Operation.changeTrust({
        asset: sdkAsset(Asset, plan.asset), source: plan.winner,
      }))
      .addOperation(Operation.endSponsoringFutureReserves({ source: plan.winner }));
  }
  return builder.addMemo(Memo.text("OrbitLoot onboard")).setTimeout(timeoutSec).build().toXDR();
}

/**
 * Full onboarding prepare: validate -> (optionally) refuse if the
 * winner account already exists -> unsigned XDR + plan + summary.
 * `loadSequence(sponsor)` and `winnerAccountExists(winner)` are
 * injected (Horizon in serve.mjs, stubs in tests). create_account
 * fails on-ledger if the account exists, so checking first turns a
 * wasted signature into a clear error. An existing account needs no
 * onboarding (native) or a plain trustline (issued) — not this tx.
 */
export async function prepareOnboarding(body, { loadSequence, winnerAccountExists } = {}) {
  const plan = normalizeOnboardingRequest(body);
  if (typeof loadSequence !== "function") throw new Error("loadSequence is required");
  if (typeof winnerAccountExists === "function" && await winnerAccountExists(plan.winner)) {
    throw new Error(
      "winner account already exists on testnet — onboarding create_account would fail; " +
      "an existing account can claim directly (issued asset: it only needs its own trustline)");
  }
  const sequence = await loadSequence(plan.sponsor);
  const unsignedXdr = buildUnsignedOnboardingXdr(plan, { sequence });
  const coSign = plan.signers.length > 1;
  return {
    ok: true, network: NETWORK, unsigned: true, unsignedXdr,
    onboarding: {
      sponsor: plan.sponsor, winner: plan.winner,
      asset: plan.asset.native ? "XLM" : `${plan.asset.code}:${plan.asset.issuer}`,
      startingBalance: plan.startingBalance, reserves: plan.reserves,
      operations: plan.operations, signers: plan.signers,
    },
    summary: plan.summary,
    signInstructions: coSign
      ? "Sponsor AND winner both sign unsignedXdr (testnet, Freighter/Stellar Lab) and submit " +
        `within ${PREPARE_TIMEOUT_SEC / 60} minutes — the winner's signature accepts the ` +
        "sponsored trustline. OrbitLoot never holds either key. After it lands, the winner " +
        "can claim the locked prize immediately."
      : "Sponsor signs unsignedXdr in Freighter (testnet) or Stellar Lab and submits it " +
        `within ${PREPARE_TIMEOUT_SEC / 60} minutes. OrbitLoot never holds the sponsor key. ` +
        "After it lands, the winner can claim the locked prize immediately.",
  };
}
