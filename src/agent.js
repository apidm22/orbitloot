// Agent / community integration surface (v0.6, MCP + Quest Board in
// v0.7): pure logic shared by the HTTP API (scripts/serve.mjs), the
// Telegram/Discord adapters (bots/), the MCP server (mcp/) and tests.
// No keys, no signing, no network here — a bot or AI agent can
// *prepare* a quest, but only the sponsor can sign it (Freighter).
// Testnet only, like the rest of OrbitLoot.
import {
  validateQuest, isStellarAddress, isBalanceId, shortenAddress,
  shortenBalanceId, expiryLabel, explorerStatusLabel,
} from "./quest.js";

export const VERSION = "0.9.0";
export const NETWORK = "testnet";
export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
export const DEFAULT_APP_BASE = "https://apidm22.github.io/orbitloot/";
export const MAX_EXPIRY_DAYS = 365;

/** Validate an app base URL (for deep links). http(s) only, no creds. */
export function normalizeBaseUrl(base, fallback = DEFAULT_APP_BASE) {
  const raw = base === undefined || base === null || base === "" ? fallback : String(base);
  let url;
  try { url = new URL(raw); } catch { throw new Error("baseUrl must be a valid http(s) URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("baseUrl must be a valid http(s) URL without credentials");
  }
  url.search = ""; url.hash = "";
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.toString();
}

export function sponsorBoardLink(base, sponsor) {
  if (!isStellarAddress(sponsor)) throw new Error("sponsor is not a valid Stellar G-address (checksum)");
  const url = new URL(normalizeBaseUrl(base));
  url.searchParams.set("sponsor", sponsor);
  return url.toString();
}
export function questClaimLink(base, balanceId) {
  if (!isBalanceId(balanceId)) throw new Error("balanceId must be a 72-hex claimable-balance id");
  const url = new URL(normalizeBaseUrl(base));
  url.searchParams.set("balance", balanceId.toLowerCase());
  return url.toString();
}

/**
 * Normalise a quest-prepare request from an agent/bot:
 * { sponsor, winner, amount|amountXlm, asset?, baseUrl?,
 *   expiresAtUnix? | expiryDays? | expiresInMinutes? }  (default 7 days)
 * Reuses validateQuest (StrKey checksum, amount caps, winner != sponsor).
 * Throws Error with a caller-facing message on any bad input.
 */
export function normalizePrepareRequest(body, nowUnix = Math.floor(Date.now() / 1000)) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("request body must be a JSON object {sponsor, winner, amount, ...}");
  }
  const given = ["expiresAtUnix", "expiryDays", "expiresInMinutes"]
    .filter((k) => body[k] !== undefined && body[k] !== null && body[k] !== "");
  if (given.length > 1) throw new Error(`give only one of expiresAtUnix / expiryDays / expiresInMinutes`);
  let expiresAtUnix;
  if (body.expiresAtUnix !== undefined && body.expiresAtUnix !== null && body.expiresAtUnix !== "") {
    expiresAtUnix = Number(body.expiresAtUnix);
    if (!Number.isInteger(expiresAtUnix)) throw new Error("expiresAtUnix must be an integer unix timestamp");
  } else if (body.expiresInMinutes !== undefined && body.expiresInMinutes !== null && body.expiresInMinutes !== "") {
    const mins = Number(body.expiresInMinutes);
    if (!Number.isFinite(mins) || mins < 1) throw new Error("expiresInMinutes must be >= 1");
    expiresAtUnix = nowUnix + Math.round(mins * 60);
  } else {
    const days = body.expiryDays === undefined || body.expiryDays === null || body.expiryDays === ""
      ? 7 : Number(body.expiryDays);
    if (!Number.isFinite(days) || days <= 0) throw new Error("expiryDays must be > 0");
    expiresAtUnix = nowUnix + Math.round(days * 86400);
  }
  if (expiresAtUnix - nowUnix < 60) throw new Error("expiry must be at least 60 seconds in the future");
  if (expiresAtUnix - nowUnix > MAX_EXPIRY_DAYS * 86400) {
    throw new Error(`expiry exceeds demo cap (${MAX_EXPIRY_DAYS} days)`);
  }
  const quest = validateQuest({
    amount: body.amount ?? body.amountXlm, asset: body.asset,
    winner: typeof body.winner === "string" ? body.winner.trim() : body.winner,
    sponsor: typeof body.sponsor === "string" ? body.sponsor.trim() : body.sponsor,
    expiresAtUnix, nowUnix,
  });
  return { quest, baseUrl: normalizeBaseUrl(body.baseUrl) };
}

/** One-line human summary a sponsor can sanity-check before signing. */
export function questSummary(quest) {
  const asset = quest.asset.native ? "XLM" : `${quest.asset.code}:${quest.asset.issuer}`;
  return `Lock ${quest.amount} ${asset} (Stellar testnet) from sponsor ` +
    `${shortenAddress(quest.sponsor)} for winner ${shortenAddress(quest.winner)}; ` +
    `winner may claim before ${new Date(quest.expiresAtUnix * 1000).toISOString()}, ` +
    `sponsor may reclaim only after. Unsigned — sponsor must sign.`;
}

/** API view of one Explorer row: row + deep links. */
export function apiQuestView(row, base) {
  return {
    ...row,
    claimLink: isBalanceId(row.id) ? questClaimLink(base, row.id) : null,
    explorerLink: `https://stellar.expert/explorer/testnet/claimable-balance/${row.id}`,
  };
}

// ------------------------------------------------------------ bot parsing
// Telegram:  /quests <sponsorG>            list a sponsor's open quests
//            /claim <balanceId>            quest state + claim deep link
//            /quest <sponsorG> <winnerG> <amount> [expiryDays] [asset]
//                                          prepare UNSIGNED lock XDR
//            /help
// The bot never holds keys: /quest returns XDR the sponsor signs.
export function parseBotCommand(text) {
  if (typeof text !== "string") return { command: null, error: "empty message" };
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || !parts[0].startsWith("/")) return { command: null, error: "not a command" };
  const command = parts[0].slice(1).split("@")[0].toLowerCase(); // strip @BotName
  const args = parts.slice(1);
  if (command === "start" || command === "help") return { command: "help", args };
  if (command === "quests") {
    if (args.length !== 1 || !isStellarAddress(args[0])) {
      return { command, error: "usage: /quests <sponsor G-address>" };
    }
    return { command, sponsor: args[0], args };
  }
  if (command === "claim") {
    if (args.length !== 1 || !isBalanceId(args[0])) {
      return { command, error: "usage: /claim <72-hex balance id>" };
    }
    return { command, balanceId: args[0].toLowerCase(), args };
  }
  if (command === "quest") {
    if (args.length < 3 || args.length > 5) {
      return { command, error: "usage: /quest <sponsor G> <winner G> <amount> [expiryDays] [asset]" };
    }
    const [sponsor, winner, amount, expiryDays, asset] = args;
    if (!isStellarAddress(sponsor)) return { command, error: "sponsor is not a valid Stellar G-address (checksum)" };
    if (!isStellarAddress(winner)) return { command, error: "winner is not a valid Stellar G-address (checksum)" };
    const days = expiryDays === undefined ? 7 : Number(expiryDays);
    if (!Number.isFinite(days) || days <= 0) return { command, error: "expiryDays must be > 0" };
    return { command, sponsor, winner, amount, expiryDays: days, asset, args };
  }
  return { command: null, error: `unknown command /${command} — try /help` };
}

export const BOT_HELP = [
  "🏆 OrbitLoot (Stellar testnet — no real funds)",
  "/quests <sponsor G-address> — open quests a sponsor locked",
  "/claim <balanceId> — quest state + claim link",
  "/quest <sponsor G> <winner G> <amount> [expiryDays] [asset] — prepare an UNSIGNED lock transaction (sponsor signs in Freighter; this bot never holds keys)",
].join("\n");

/** Plain-text quest list (Telegram/Discord safe, capped for chat). */
export function formatQuestList(quests, { sponsor, boardLink, limit = 10 } = {}) {
  const list = quests || [];
  if (!list.length) {
    return `No open quests for sponsor ${sponsor ? shortenAddress(sponsor) : "?"} — ` +
      "nothing locked yet, or every prize was already claimed/reclaimed.";
  }
  const lines = [`🏆 ${list.length} open quest(s)${sponsor ? ` from ${shortenAddress(sponsor)}` : ""}:`];
  for (const q of list.slice(0, limit)) {
    lines.push(`• ${q.amount} ${q.assetLabel ?? q.asset} — ${q.statusLabel ?? explorerStatusLabel(q.state)}, ` +
      `${q.expiryLabel ?? expiryLabel(q.secondsLeft)}` +
      (q.winner ? `, winner ${shortenAddress(q.winner)}` : "") +
      (q.claimLink ? `\n  ${q.claimLink}` : ""));
  }
  if (list.length > limit) lines.push(`…and ${list.length - limit} more${boardLink ? `: ${boardLink}` : ""}`);
  else if (boardLink) lines.push(`Board: ${boardLink}`);
  return lines.join("\n");
}

export function formatQuestDetail(q) {
  if (!q) return "⚪ Claimed / gone — that balance no longer exists on Horizon (claimed, reclaimed, or never existed).";
  return [
    `${q.statusLabel ?? explorerStatusLabel(q.state)} — ${q.amount} ${q.assetLabel ?? q.asset}`,
    `Winner: ${q.winner ?? "—"}`,
    `Sponsor: ${q.sponsor ?? "—"}`,
    `Expiry: ${q.expiryLabel ?? expiryLabel(q.secondsLeft)}` +
      (q.expiresAtUnix ? ` (${new Date(q.expiresAtUnix * 1000).toISOString()})` : ""),
    q.claimLink ? `Claim: ${q.claimLink}` : null,
    q.explorerLink ? `Explorer: ${q.explorerLink}` : null,
  ].filter(Boolean).join("\n");
}

export function formatPrepared(prepared) {
  return [
    "📝 Unsigned quest lock prepared (Stellar testnet).",
    prepared.summary,
    "Sponsor: sign this XDR in Freighter (or Stellar Lab) and submit — the bot/agent never holds your key:",
    prepared.unsignedXdr,
    prepared.links?.sponsorBoard ? `After submitting, quests appear on your board: ${prepared.links.sponsorBoard}` : null,
    "The claim link (?balance=<id>) exists once the lock is on-chain; /quests <sponsor> will list it.",
  ].filter(Boolean).join("\n");
}

// ------------------------------------------------------------- Discord
/** Discord slash-command definitions (register with your own bot token). */
export const DISCORD_COMMANDS = [
  { name: "quests", description: "List a sponsor's open OrbitLoot quests (testnet)",
    options: [{ name: "sponsor", description: "Sponsor G-address", type: 3, required: true }] },
  { name: "claim", description: "Show quest state + claim link",
    options: [{ name: "balance_id", description: "72-hex claimable-balance id", type: 3, required: true }] },
  { name: "quest", description: "Prepare an UNSIGNED quest lock XDR (sponsor signs)",
    options: [
      { name: "sponsor", description: "Sponsor G-address", type: 3, required: true },
      { name: "winner", description: "Winner G-address", type: 3, required: true },
      { name: "amount", description: "Prize amount, e.g. 5", type: 3, required: true },
      { name: "expiry_days", description: "Claim window in days (default 7)", type: 10, required: false },
      { name: "asset", description: "XLM or CODE:ISSUER", type: 3, required: false },
    ] },
];

/** Webhook-compatible Discord payload (works with a channel webhook URL,
 *  no bot gateway needed) and the embed half of a slash reply. */
export function discordEmbed({ title, description, url, fields } = {}) {
  const embed = { title: String(title ?? "OrbitLoot quest").slice(0, 256),
    description: String(description ?? "").slice(0, 4096), color: 0x7c5cff };
  if (url) embed.url = url;
  if (Array.isArray(fields) && fields.length) {
    embed.fields = fields.slice(0, 25).map((f) => ({
      name: String(f.name).slice(0, 256), value: String(f.value).slice(0, 1024),
      inline: Boolean(f.inline),
    }));
  }
  embed.footer = { text: "OrbitLoot · Stellar testnet · no real funds" };
  return embed;
}
export function discordWebhookPayload(questOrList, { sponsor, boardLink } = {}) {
  const quests = Array.isArray(questOrList) ? questOrList : [questOrList].filter(Boolean);
  return {
    username: "OrbitLoot",
    embeds: [discordEmbed({
      title: sponsor ? `Open quests from ${shortenAddress(sponsor)}` : "OrbitLoot quest",
      description: formatQuestList(quests, { sponsor, boardLink }),
      url: boardLink,
    })],
  };
}

/** Map a Discord slash interaction to the same command shape Telegram
 *  uses, so both adapters share one handler. Pure; no token needed. */
export function parseDiscordInteraction(interaction) {
  const name = interaction?.data?.name;
  const opts = Object.fromEntries((interaction?.data?.options || []).map((o) => [o.name, o.value]));
  if (name === "quests") {
    return isStellarAddress(opts.sponsor)
      ? { command: "quests", sponsor: opts.sponsor }
      : { command: "quests", error: "sponsor is not a valid Stellar G-address (checksum)" };
  }
  if (name === "claim") {
    return isBalanceId(opts.balance_id)
      ? { command: "claim", balanceId: String(opts.balance_id).toLowerCase() }
      : { command: "claim", error: "balance_id must be a 72-hex claimable-balance id" };
  }
  if (name === "quest") {
    if (!isStellarAddress(opts.sponsor)) return { command: "quest", error: "sponsor is not a valid Stellar G-address (checksum)" };
    if (!isStellarAddress(opts.winner)) return { command: "quest", error: "winner is not a valid Stellar G-address (checksum)" };
    return { command: "quest", sponsor: opts.sponsor, winner: opts.winner,
      amount: String(opts.amount ?? ""), expiryDays: opts.expiry_days ?? 7, asset: opts.asset };
  }
  return { command: null, error: `unknown command ${name ?? "?"} — try /quests, /claim or /quest` };
}

/** Discord interaction response (type 4 = message) from reply text. */
export function discordInteractionResponse(text, { embed } = {}) {
  const data = { content: String(text).slice(0, 2000) };
  if (embed) data.embeds = [embed];
  return { type: 4, data };
}
