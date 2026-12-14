// OrbitLoot Telegram bot adapter — zero new dependencies (Bot API via
// fetch, long polling). The bot holds NO Stellar keys: /quest returns
// an unsigned XDR for the sponsor to sign in Freighter.
//
// Go live (operator's own bot — honest limit: we cannot ship a token):
//   1. Create a bot with @BotFather, get its token.
//   2. npm run serve            (the agent API the bot talks to)
//   3. TELEGRAM_BOT_TOKEN=… ORBITLOOT_API_URL=http://localhost:4173 \
//        node bots/telegram.mjs
// Verify without a token:  node bots/telegram.mjs --dry-run   (selftest)
import { parseBotCommand, BOT_HELP } from "../src/agent.js";
import { handleCommand, DEFAULT_API_BASE } from "./handler.mjs";

export { parseBotCommand, handleCommand };

const W = "GAXLEDY6SCGAI5Y7LRCEGHPNU34EFYVD3IZMW2RQRDHLAH7OSJWPHOWV";
const S = "GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR";

/** Selftest with a stub API (labelled fixtures — not live data): proves
 *  parsing, formatting and the prepare round-trip without any token. */
export async function selftest() {
  const calls = [];
  const stubFetch = async (url, opts) => {
    calls.push(url);
    const json = (obj, status = 200) => ({ ok: status < 300, status, json: async () => obj });
    if (url.includes("/api/quests")) return json({ boardLink: "https://example.com/?sponsor=" + S,
      quests: [{ amount: "5.0000000", assetLabel: "XLM", statusLabel: "🟢 Claimable by winner",
        expiryLabel: "expires in 12d 4h", winner: W, claimLink: "https://example.com/?balance=" + "ab".repeat(36) }] });
    if (url.includes("/api/quest/prepare")) {
      const body = JSON.parse(opts.body);
      return json({ summary: `Lock ${body.amount} XLM for ${body.winner}`, unsignedXdr: "AAAA-selftest-xdr",
        links: { sponsorBoard: "https://example.com/?sponsor=" + body.sponsor } });
    }
    if (url.includes("/api/quest/")) return json({ error: "claimed / gone" }, 404);
    return json({ error: "not found" }, 404);
  };
  const checks = [];
  const check = (name, cond) => { checks.push([name, Boolean(cond)]); };
  check("help parses", parseBotCommand("/help").command === "help");
  check("quests parses + strips @BotName", parseBotCommand(`/quests@OrbitLootBot ${S}`).sponsor === S);
  check("quests rejects bad address", Boolean(parseBotCommand("/quests nope").error));
  check("claim rejects bad id", Boolean(parseBotCommand("/claim xyz").error));
  check("quest parses defaults", parseBotCommand(`/quest ${S} ${W} 5`).expiryDays === 7);
  const list = await handleCommand(parseBotCommand(`/quests ${S}`), { fetchFn: stubFetch });
  check("quests reply lists prize + claim link", list.includes("5.0000000 XLM") && list.includes("?balance="));
  const prep = await handleCommand(parseBotCommand(`/quest ${S} ${W} 5 7`), { fetchFn: stubFetch });
  check("quest reply carries unsigned XDR", prep.includes("AAAA-selftest-xdr") && /[Uu]nsigned/.test(prep));
  const gone = await handleCommand(parseBotCommand(`/claim ${"ab".repeat(36)}`), { fetchFn: stubFetch });
  check("claim 404 -> claimed/gone", gone.includes("Claimed / gone"));
  check("help text mentions no-keys", BOT_HELP.includes("never holds keys"));
  const failed = checks.filter(([, ok]) => !ok);
  for (const [name, ok] of checks) console.log(`${ok ? "✔" : "✘"} telegram selftest: ${name}`);
  if (failed.length) throw new Error(`telegram selftest failed: ${failed.map(([n]) => n).join(", ")}`);
  console.log(`telegram selftest: ${checks.length}/${checks.length} pass (stub API, no token, no live data)`);
  return checks.length;
}

async function poll(token, apiBase) {
  const api = `https://api.telegram.org/bot${token}`;
  let offset = 0;
  console.log(`OrbitLoot Telegram bot polling (API: ${apiBase}). Ctrl-C to stop.`);
  for (;;) {
    try {
      const r = await fetch(`${api}/getUpdates?timeout=30&offset=${offset}`);
      const data = await r.json();
      for (const update of data.result || []) {
        offset = update.update_id + 1;
        const msg = update.message;
        if (!msg?.text || !msg.chat?.id) continue;
        const reply = await handleCommand(parseBotCommand(msg.text), { apiBase });
        await fetch(`${api}/sendMessage`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: msg.chat.id, text: reply.slice(0, 4096),
            disable_web_page_preview: true }),
        });
      }
    } catch (e) {
      console.error(`poll error: ${e.message} — retrying in 5s`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = process.argv.includes("--dry-run") || process.argv.includes("--selftest");
  if (dryRun) {
    await selftest();
  } else if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.error("TELEGRAM_BOT_TOKEN not set. Create a bot via @BotFather and pass its token via env,");
    console.error("or verify the logic token-free:  node bots/telegram.mjs --dry-run");
    process.exit(2);
  } else {
    await poll(process.env.TELEGRAM_BOT_TOKEN, process.env.ORBITLOOT_API_URL || DEFAULT_API_BASE);
  }
}
