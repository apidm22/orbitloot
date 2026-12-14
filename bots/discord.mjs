// OrbitLoot Discord adapter — two token-light surfaces, zero new deps:
//  1. Webhook: post a quest-board embed to a channel webhook URL
//     (DISCORD_WEBHOOK_URL env). No bot account needed.
//  2. Slash commands: command definitions + interaction handler that
//     returns a Discord interaction response. Hosting the interactions
//     endpoint (signature verification + a public HTTPS URL) and
//     registering commands need the operator's own Discord app/token —
//     that part is a stub here, tested token-free below.
// The adapter holds NO Stellar keys: /quest prepares unsigned XDR.
import {
  DISCORD_COMMANDS, discordEmbed, discordWebhookPayload,
  parseDiscordInteraction, discordInteractionResponse, formatQuestList,
} from "../src/agent.js";
import { handleCommand, DEFAULT_API_BASE } from "./handler.mjs";

export {
  DISCORD_COMMANDS, discordEmbed, discordWebhookPayload,
  parseDiscordInteraction, discordInteractionResponse,
};

/** Slash interaction -> interaction response, via the shared handler. */
export async function handleDiscordInteraction(interaction, deps = {}) {
  const parsed = parseDiscordInteraction(interaction);
  const text = await handleCommand(parsed, deps);
  const embed = parsed.command === "quests" && !parsed.error
    ? discordEmbed({ title: "🏆 OrbitLoot quests", description: text })
    : undefined;
  return discordInteractionResponse(text, { embed });
}

/** Post a quest board to a Discord channel webhook (operator's URL). */
export async function postQuestBoardToWebhook(webhookUrl, { sponsor, apiBase = DEFAULT_API_BASE, fetchFn = fetch } = {}) {
  if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(String(webhookUrl || ""))) {
    throw new Error("DISCORD_WEBHOOK_URL must be a discord.com channel webhook URL");
  }
  const r = await fetchFn(`${String(apiBase).replace(/\/+$/, "")}/api/quests?sponsor=${encodeURIComponent(sponsor)}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `OrbitLoot API HTTP ${r.status}`);
  const payload = discordWebhookPayload(data.quests, { sponsor, boardLink: data.boardLink });
  const hook = await fetchFn(webhookUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!hook.ok) throw new Error(`Discord webhook HTTP ${hook.status}`);
  return payload;
}

const W = "GAXLEDY6SCGAI5Y7LRCEGHPNU34EFYVD3IZMW2RQRDHLAH7OSJWPHOWV";
const S = "GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR";

/** Token-free selftest (stub API, labelled fixtures — not live data). */
export async function selftest() {
  const stubFetch = async (url) => ({
    ok: true, status: 200,
    json: async () => url.includes("/api/quests")
      ? { boardLink: "https://example.com/?sponsor=" + S,
          quests: [{ amount: "5.0000000", assetLabel: "XLM", statusLabel: "🟢 Claimable by winner",
            expiryLabel: "expires in 12d 4h", winner: W, claimLink: "https://example.com/?balance=" + "ab".repeat(36) }] }
      : {},
  });
  const checks = [];
  const check = (name, cond) => checks.push([name, Boolean(cond)]);
  check("3 slash commands defined", DISCORD_COMMANDS.map((c) => c.name).join(",") === "quests,claim,quest");
  const parsed = parseDiscordInteraction({ data: { name: "quests", options: [{ name: "sponsor", value: S }] } });
  check("slash /quests parses", parsed.command === "quests" && parsed.sponsor === S);
  check("slash rejects bad sponsor",
    Boolean(parseDiscordInteraction({ data: { name: "quests", options: [{ name: "sponsor", value: "nope" }] } }).error));
  const resp = await handleDiscordInteraction(
    { data: { name: "quests", options: [{ name: "sponsor", value: S }] } }, { fetchFn: stubFetch });
  check("interaction response type 4 + embed", resp.type === 4 && resp.data.embeds?.[0]?.title.includes("OrbitLoot"));
  check("reply lists prize", resp.data.content.includes("5.0000000 XLM"));
  const payload = discordWebhookPayload(
    [{ amount: "5.0000000", assetLabel: "XLM", statusLabel: "🟢 Claimable by winner",
       expiryLabel: "expires in 12d 4h", winner: W, claimLink: "https://example.com/?balance=x" }],
    { sponsor: S, boardLink: "https://example.com/?sponsor=" + S });
  check("webhook payload shape", payload.username === "OrbitLoot" && payload.embeds[0].footer.text.includes("testnet"));
  check("formatQuestList empty state", formatQuestList([], { sponsor: S }).includes("No open quests"));
  let webhookRejected = false;
  try { await postQuestBoardToWebhook("https://evil.example/hook", { sponsor: S, fetchFn: stubFetch }); }
  catch { webhookRejected = true; }
  check("non-Discord webhook URL rejected", webhookRejected);
  const failed = checks.filter(([, ok]) => !ok);
  for (const [name, ok] of checks) console.log(`${ok ? "✔" : "✘"} discord selftest: ${name}`);
  if (failed.length) throw new Error(`discord selftest failed: ${failed.map(([n]) => n).join(", ")}`);
  console.log(`discord selftest: ${checks.length}/${checks.length} pass (stub API, no token, no live data)`);
  return checks.length;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes("--dry-run") || process.argv.includes("--selftest")) {
    await selftest();
  } else if (process.env.DISCORD_WEBHOOK_URL && process.argv[2]) {
    const sponsor = process.argv[2];
    await postQuestBoardToWebhook(process.env.DISCORD_WEBHOOK_URL, {
      sponsor, apiBase: process.env.ORBITLOOT_API_URL || DEFAULT_API_BASE,
    });
    console.log(`Posted quest board for ${sponsor} to Discord webhook.`);
  } else {
    console.error("Usage: node bots/discord.mjs --dry-run");
    console.error("   or: DISCORD_WEBHOOK_URL=… node bots/discord.mjs <sponsor G-address>");
    console.error("Slash commands need your own Discord app + interactions endpoint (see README).");
    process.exit(2);
  }
}
