// Sponsor-funded winner onboarding (v0.9) — pure logic, unit-tested.
//
// The claim-friction problem: a brand-new winner has no Stellar account
// at all, so they cannot claim a claimable balance (claiming needs an
// existing account; an issued asset also needs a trustline). The sponsor
// fixes that in ONE transaction, before or after locking the prize:
//
//   1. create_account        sponsor -> winner, minimal starting balance
//   2. begin_sponsoring_future_reserves   (issued asset only, sponsor)
//   3. change_trust          source = winner, reserve paid by sponsor
//   4. end_sponsoring_future_reserves     source = winner
//
// Reserve maths (Stellar base reserve 0.5 XLM): a new account needs
// 2 base reserves = 1.0 XLM minimum balance. A trustline subentry would
// normally add 0.5 XLM to the winner's minimum; sponsored, that 0.5 XLM
// reserve is held by the SPONSOR instead, so the winner's starting
// balance stays 1.0 XLM + a small fee buffer. Honest cost to the
// sponsor per brand-new winner: the starting balance (the winner's to
// keep) plus, for issued assets, 0.5 XLM of sponsored reserve locked
// while the trustline exists. Testnet demo — no real funds; on mainnet
// that cost is real and is the organiser's onboarding subsidy.
//
// Signing: native-only onboarding is sponsor-only. With a sponsored
// trustline the WINNER must co-sign (change_trust + end_sponsoring are
// sourced from the winner — accepting a sponsored reserve is the
// winner's act). The winner therefore needs their own keypair (e.g.
// generated in Freighter) before onboarding; OrbitLoot never holds it
// in the API path (the proof script uses a throwaway testnet key).
import { isStellarAddress, parseAsset, shortenAddress } from "./quest.js";

export const BASE_RESERVE_XLM = 0.5;
export const ACCOUNT_RESERVES = 2; // every account: 2 base reserves
export const ACCOUNT_MIN_XLM = BASE_RESERVE_XLM * ACCOUNT_RESERVES; // 1.0
export const TRUSTLINE_RESERVE_XLM = BASE_RESERVE_XLM; // 0.5, sponsor-held
export const DEFAULT_FEE_BUFFER_XLM = 0.01; // ~100 claim fees at base fee
export const MIN_STARTING_XLM = ACCOUNT_MIN_XLM + 0.0001; // +1 generous fee
export const MAX_STARTING_XLM = 10; // demo cap, like quest amount caps

const fmt = (n) => n.toFixed(7);

/**
 * Validate an onboarding request and return the plan:
 * { sponsor, winner, asset, startingBalance, reserves, operations,
 *   signers, summary }
 * Input: { sponsor, winner, asset?, startingBalanceXlm? }
 * asset omitted/"XLM" = native-only (no trustline, sponsor signs alone).
 * Throws Error with a caller-facing message on bad input.
 */
export function validateOnboarding({ sponsor, winner, asset, startingBalanceXlm } = {}) {
  for (const [name, addr] of [["winner", winner], ["sponsor", sponsor]]) {
    if (!isStellarAddress(addr)) {
      throw new Error(`${name} is not a valid Stellar G-address (checksum)`);
    }
  }
  if (winner === sponsor) throw new Error("winner and sponsor must differ");
  const parsedAsset = parseAsset(asset);
  const starting = startingBalanceXlm === undefined || startingBalanceXlm === null
    || startingBalanceXlm === ""
    ? ACCOUNT_MIN_XLM + DEFAULT_FEE_BUFFER_XLM
    : Number(startingBalanceXlm);
  if (!Number.isFinite(starting)) throw new Error("startingBalanceXlm must be a number");
  if (starting < MIN_STARTING_XLM) {
    throw new Error(
      `startingBalanceXlm must be at least ${MIN_STARTING_XLM} ` +
      `(${ACCOUNT_MIN_XLM} XLM account reserve + fee buffer so the winner can pay the claim fee)`);
  }
  if (starting > MAX_STARTING_XLM) {
    throw new Error(`startingBalanceXlm exceeds demo cap (${MAX_STARTING_XLM} XLM)`);
  }
  const issued = !parsedAsset.native;
  const operations = [
    { type: "create_account", source: sponsor, destination: winner,
      startingBalance: fmt(starting) },
  ];
  if (issued) {
    operations.push(
      { type: "begin_sponsoring_future_reserves", source: sponsor, sponsoredId: winner },
      { type: "change_trust", source: winner,
        asset: `${parsedAsset.code}:${parsedAsset.issuer}` },
      { type: "end_sponsoring_future_reserves", source: winner },
    );
  }
  const plan = {
    sponsor, winner, asset: parsedAsset,
    startingBalance: fmt(starting),
    reserves: {
      accountReserveXlm: fmt(ACCOUNT_MIN_XLM), // inside starting balance
      feeBufferXlm: fmt(starting - ACCOUNT_MIN_XLM),
      trustlineReserveXlm: issued ? fmt(TRUSTLINE_RESERVE_XLM) : fmt(0),
      trustlineReservePaidBy: issued
        ? "sponsor (sponsored reserve — winner's minimum balance does not rise)"
        : "none (native XLM needs no trustline)",
      // What leaves / locks from the sponsor for this onboarding.
      sponsorOutlayXlm: fmt(starting + (issued ? TRUSTLINE_RESERVE_XLM : 0)),
    },
    operations,
    signers: issued ? [sponsor, winner] : [sponsor],
  };
  plan.summary = onboardingSummary(plan);
  return plan;
}

/** One-line human summary a sponsor/winner can sanity-check pre-signing. */
export function onboardingSummary(plan) {
  const assetPart = plan.asset.native
    ? "native XLM prize (no trustline needed)"
    : `${plan.asset.code}:${shortenAddress(plan.asset.issuer)} prize with a ` +
      `sponsor-paid trustline reserve (${plan.reserves.trustlineReserveXlm} XLM held by sponsor)`;
  const signers = plan.signers.length > 1
    ? "Sponsor AND winner must sign (winner accepts the sponsored trustline)"
    : "Sponsor signs alone";
  return `Onboard brand-new winner ${shortenAddress(plan.winner)} (Stellar testnet): ` +
    `sponsor ${shortenAddress(plan.sponsor)} creates their account with ` +
    `${plan.startingBalance} XLM (${plan.reserves.accountReserveXlm} reserve + ` +
    `${plan.reserves.feeBufferXlm} fee buffer) for a ${assetPart}; ` +
    `sponsor outlay ${plan.reserves.sponsorOutlayXlm} XLM. ${signers}. Unsigned.`;
}

/** Normalise an API onboarding-prepare body (shared validation). */
export function normalizeOnboardingRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("request body must be a JSON object {sponsor, winner, asset?, startingBalanceXlm?}");
  }
  return validateOnboarding({
    sponsor: typeof body.sponsor === "string" ? body.sponsor.trim() : body.sponsor,
    winner: typeof body.winner === "string" ? body.winner.trim() : body.winner,
    asset: body.asset,
    startingBalanceXlm: body.startingBalanceXlm ?? body.startingBalance,
  });
}
