// Shared bot command handler for Telegram + Discord adapters.
// Talks to the OrbitLoot agent API (scripts/serve.mjs); holds no keys.
// /quest only *prepares* an unsigned XDR — the sponsor signs it.
import {
  BOT_HELP, formatQuestList, formatQuestDetail, formatPrepared,
} from "../src/agent.js";

export const DEFAULT_API_BASE = "http://localhost:4173";

/**
 * parsed: parseBotCommand() / parseDiscordInteraction() output.
 * fetchFn + apiBase injectable for tests. Returns reply text; never throws.
 */
export async function handleCommand(parsed, { apiBase = DEFAULT_API_BASE, fetchFn = fetch } = {}) {
  const base = String(apiBase).replace(/\/+$/, "");
  if (!parsed || parsed.error) return `⚠️ ${parsed?.error || "unknown command"} — try /help`;
  try {
    if (parsed.command === "help") return BOT_HELP;
    if (parsed.command === "quests") {
      const r = await fetchFn(`${base}/api/quests?sponsor=${encodeURIComponent(parsed.sponsor)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return `⚠️ ${data.error || `API HTTP ${r.status}`}`;
      return formatQuestList(data.quests, { sponsor: parsed.sponsor, boardLink: data.boardLink });
    }
    if (parsed.command === "claim") {
      const r = await fetchFn(`${base}/api/quest/${parsed.balanceId}`);
      const data = await r.json().catch(() => ({}));
      if (r.status === 404) return formatQuestDetail(null);
      if (!r.ok) return `⚠️ ${data.error || `API HTTP ${r.status}`}`;
      return formatQuestDetail(data.quest);
    }
    if (parsed.command === "quest") {
      const r = await fetchFn(`${base}/api/quest/prepare`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sponsor: parsed.sponsor, winner: parsed.winner, amount: parsed.amount,
          expiryDays: parsed.expiryDays, asset: parsed.asset || undefined,
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return `⚠️ ${data.error || `API HTTP ${r.status}`}`;
      return formatPrepared(data);
    }
    return `⚠️ unknown command — try /help`;
  } catch (e) {
    return `⚠️ Could not reach the OrbitLoot API at ${base} (${e.message}). Is \`npm run serve\` running?`;
  }
}
