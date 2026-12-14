import { test } from "node:test";
import assert from "node:assert/strict";
import { Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  normalizePrepareRequest, questSummary, normalizeBaseUrl, sponsorBoardLink,
  questClaimLink, apiQuestView, parseBotCommand, formatQuestList,
  formatQuestDetail, formatPrepared, DISCORD_COMMANDS, discordEmbed,
  discordWebhookPayload, parseDiscordInteraction, discordInteractionResponse,
} from "../src/agent.js";
import { buildUnsignedLockXdr, prepareQuest } from "../src/prepare.js";
import { handleCommand } from "../bots/handler.mjs";
import { selftest as telegramSelftest } from "../bots/telegram.mjs";
import { handleDiscordInteraction, postQuestBoardToWebhook, selftest as discordSelftest }
  from "../bots/discord.mjs";
import { shapeWidgetQuests, widgetHtml } from "../public/widget.js";
import { explorerRows } from "../src/quest.js";

const W = "GAXLEDY6SCGAI5Y7LRCEGHPNU34EFYVD3IZMW2RQRDHLAH7OSJWPHOWV";
const S = "GCVVPDB7W7P3UYY34GDR4UAVLGNNDUR52AW2TSJJVSOKMU2R3ATIN7PR";
const NOW = 1_700_000_000, DAY = 86400;

// ------------------------------------------------------------ prepare
test("normalizePrepareRequest: defaults, expiry forms, asset", () => {
  const a = normalizePrepareRequest({ sponsor: S, winner: W, amount: "5" }, NOW);
  assert.equal(a.quest.amount, "5.0000000");
  assert.equal(a.quest.expiresAtUnix, NOW + 7 * DAY); // default 7 days
  const b = normalizePrepareRequest(
    { sponsor: S, winner: W, amountXlm: 2, expiresInMinutes: 90, asset: `USD:${S}` }, NOW);
  assert.equal(b.quest.expiresAtUnix, NOW + 90 * 60);
  assert.equal(b.quest.asset.code, "USD");
  const c = normalizePrepareRequest(
    { sponsor: S, winner: W, amount: 1, expiresAtUnix: NOW + DAY, baseUrl: "https://example.com/app" }, NOW);
  assert.equal(c.baseUrl, "https://example.com/app/");
});

test("normalizePrepareRequest: bad input rejected with clear errors", () => {
  const bad = (body, re) => assert.throws(() => normalizePrepareRequest(body, NOW), re);
  bad(null, /JSON object/);
  bad({ sponsor: "G" + "A".repeat(55), winner: W, amount: 5 }, /checksum/); // typo'd sponsor
  bad({ sponsor: S, winner: "nope", amount: 5 }, /checksum/);
  bad({ sponsor: S, winner: S, amount: 5 }, /differ/);
  bad({ sponsor: S, winner: W, amount: 0 }, /> 0/);
  bad({ sponsor: S, winner: W, amount: "0.00000001" }, /precision/);
  bad({ sponsor: S, winner: W, amount: 99999 }, /cap/);
  bad({ sponsor: S, winner: W, amount: 5, asset: "USD" }, /asset/);
  bad({ sponsor: S, winner: W, amount: 5, expiresAtUnix: NOW - 1 }, /60 seconds|future/);
  bad({ sponsor: S, winner: W, amount: 5, expiryDays: 400 }, /365/);
  bad({ sponsor: S, winner: W, amount: 5, expiryDays: 7, expiresAtUnix: NOW + DAY }, /only one/);
  bad({ sponsor: S, winner: W, amount: 5, baseUrl: "javascript:alert(1)" }, /baseUrl/);
  bad({ sponsor: S, winner: W, amount: 5, baseUrl: "https://user:pass@example.com/" }, /baseUrl/);
});

test("prepareQuest: unsigned XDR decodes to the exact escrow, zero signatures", async () => {
  const prepared = await prepareQuest(
    { sponsor: S, winner: W, amount: "5", expiryDays: 7, baseUrl: "https://example.com/" },
    { loadSequence: async (sponsor) => { assert.equal(sponsor, S); return "12345"; }, nowUnix: NOW });
  assert.equal(prepared.unsigned, true);
  assert.equal(prepared.network, "testnet");
  assert.match(prepared.summary, /Lock 5\.0000000 XLM/);
  assert.equal(prepared.links.sponsorBoard, `https://example.com/?sponsor=${S}`);
  assert.equal(prepared.links.claimTemplate, "https://example.com/?balance={balanceId}");
  const tx = TransactionBuilder.fromXDR(prepared.unsignedXdr, Networks.TESTNET);
  assert.equal(tx.signatures.length, 0); // sponsor signs — we never do
  assert.equal(tx.source, S);
  assert.equal(tx.operations.length, 1);
  const op = tx.operations[0];
  assert.equal(op.type, "createClaimableBalance");
  assert.equal(op.amount, "5.0000000");
  assert.equal(op.asset.isNative(), true);
  assert.deepEqual(op.claimants.map((c) => c.destination), [W, S]);
  // Decoded predicates are SDK class instances (not plain JSON).
  assert.equal(op.claimants[0].predicate.type, "claimPredicateBeforeAbsoluteTime");
  assert.equal(Number(op.claimants[0].predicate.absBefore), NOW + 7 * DAY);
  assert.equal(op.claimants[1].predicate.type, "claimPredicateNot");
  assert.equal(Number(op.claimants[1].predicate.notPredicate.absBefore), NOW + 7 * DAY);
});

test("prepareQuest: issued asset + bad sequence / unfunded sponsor errors", async () => {
  const p = await prepareQuest(
    { sponsor: S, winner: W, amount: "25", asset: `USD:${S}` },
    { loadSequence: async () => "7", nowUnix: NOW });
  const op = TransactionBuilder.fromXDR(p.unsignedXdr, Networks.TESTNET).operations[0];
  assert.equal(op.asset.getCode(), "USD");
  assert.equal(op.asset.getIssuer(), S);
  const { quest } = normalizePrepareRequest({ sponsor: S, winner: W, amount: 1 }, NOW);
  assert.throws(() => buildUnsignedLockXdr(quest, {}), /sequence/);
  assert.throws(() => buildUnsignedLockXdr(quest, { sequence: "abc" }), /sequence/);
  await assert.rejects(
    prepareQuest({ sponsor: S, winner: W, amount: 1 },
      { loadSequence: async () => { throw new Error("sponsor account not found on testnet"); }, nowUnix: NOW }),
    /not found/);
});

test("links + summary + apiQuestView shaping", () => {
  assert.equal(normalizeBaseUrl("https://example.com/app?x=1#y"), "https://example.com/app/");
  assert.equal(sponsorBoardLink("https://example.com/", S), `https://example.com/?sponsor=${S}`);
  const id = "ab".repeat(36);
  assert.equal(questClaimLink("https://example.com/", id.toUpperCase()),
    `https://example.com/?balance=${id}`);
  assert.throws(() => questClaimLink("https://example.com/", "nope"), /72-hex/);
  const { quest } = normalizePrepareRequest({ sponsor: S, winner: W, amount: 5 }, NOW);
  assert.match(questSummary(quest), /Unsigned — sponsor must sign/);
  const view = apiQuestView({ id, amount: "5.0000000" }, "https://example.com/");
  assert.equal(view.claimLink, `https://example.com/?balance=${id}`);
  assert.match(view.explorerLink, /stellar\.expert\/explorer\/testnet\/claimable-balance\//);
});

// ------------------------------------------------------------ telegram
test("parseBotCommand: all commands + rejection paths", () => {
  assert.equal(parseBotCommand("/start").command, "help");
  assert.equal(parseBotCommand(`/quests@OrbitLootBot ${S}`).sponsor, S);
  assert.equal(parseBotCommand(`/claim ${"AB".repeat(36)}`).balanceId, "ab".repeat(36));
  const q = parseBotCommand(`/quest ${S} ${W} 5 14 USD:${S}`);
  assert.deepEqual([q.command, q.amount, q.expiryDays, q.asset], ["quest", "5", 14, `USD:${S}`]);
  assert.match(parseBotCommand("/quests").error, /usage/);
  assert.match(parseBotCommand("/quests " + "G" + "A".repeat(55)).error, /usage/);
  assert.match(parseBotCommand("/claim xyz").error, /usage/);
  assert.match(parseBotCommand(`/quest ${S} nope 5`).error, /winner/);
  assert.match(parseBotCommand(`/quest ${S} ${W}`).error, /usage/);
  assert.match(parseBotCommand("hello").error, /not a command/);
  assert.match(parseBotCommand("/bogus").error, /unknown command/);
  assert.match(parseBotCommand(null).error, /empty/);
});

const stubApi = (routes) => async (url, opts) => {
  for (const [needle, [status, obj]] of Object.entries(routes)) {
    if (url.includes(needle)) return { ok: status < 300, status, json: async () => obj };
  }
  return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
};
const questRow = { amount: "5.0000000", assetLabel: "XLM", statusLabel: "🟢 Claimable by winner",
  expiryLabel: "expires in 12d 4h", winner: W, sponsor: S, state: "claimable-by-winner",
  claimLink: "https://example.com/?balance=" + "ab".repeat(36) };

test("handleCommand: quests / claim / quest / errors via stub API", async () => {
  const fetchFn = stubApi({
    "/api/quests": [200, { quests: [questRow], boardLink: "https://example.com/?sponsor=" + S }],
    "/api/quest/prepare": [200, { summary: "Lock 5 XLM", unsignedXdr: "AAAA-xdr",
      links: { sponsorBoard: "https://example.com/?sponsor=" + S } }],
    "/api/quest/": [404, { error: "claimed / gone" }],
  });
  assert.match(await handleCommand(parseBotCommand(`/quests ${S}`), { fetchFn }), /5\.0000000 XLM/);
  assert.match(await handleCommand(parseBotCommand(`/claim ${"ab".repeat(36)}`), { fetchFn }), /Claimed \/ gone/);
  const prep = await handleCommand(parseBotCommand(`/quest ${S} ${W} 5`), { fetchFn });
  assert.match(prep, /AAAA-xdr/);
  assert.match(prep, /never holds your key/);
  assert.match(await handleCommand({ command: null, error: "nope" }, { fetchFn }), /⚠️ nope/);
  const down = await handleCommand(parseBotCommand(`/quests ${S}`),
    { fetchFn: async () => { throw new Error("ECONNREFUSED"); } });
  assert.match(down, /Could not reach the OrbitLoot API/);
});

test("formatters: list cap, empty, detail, prepared", () => {
  assert.match(formatQuestList([], { sponsor: S }), /No open quests/);
  const many = Array.from({ length: 12 }, () => questRow);
  const text = formatQuestList(many, { sponsor: S, boardLink: "https://example.com/board" });
  assert.match(text, /12 open quest/);
  assert.match(text, /and 2 more: https:\/\/example\.com\/board/);
  assert.match(formatQuestDetail(null), /Claimed \/ gone/);
  assert.match(formatQuestDetail(questRow), /Winner: GAXLEDY6/);
  assert.match(formatPrepared({ summary: "s", unsignedXdr: "X", links: {} }), /sign this XDR in Freighter/);
});

test("telegram + discord selftests pass token-free", async () => {
  assert.ok(await telegramSelftest() >= 8);
  assert.ok(await discordSelftest() >= 7);
});

// ------------------------------------------------------------ discord
test("discord: commands, embed caps, webhook payload, slash parsing", () => {
  assert.deepEqual(DISCORD_COMMANDS.map((c) => c.name), ["quests", "claim", "quest"]);
  const embed = discordEmbed({ title: "t".repeat(300), description: "d".repeat(5000),
    fields: [{ name: "n", value: "v", inline: true }] });
  assert.equal(embed.title.length, 256);
  assert.equal(embed.description.length, 4096);
  assert.equal(embed.fields[0].inline, true);
  const payload = discordWebhookPayload([questRow], { sponsor: S, boardLink: "https://example.com/" });
  assert.equal(payload.username, "OrbitLoot");
  assert.match(payload.embeds[0].description, /5\.0000000 XLM/);
  assert.deepEqual(
    parseDiscordInteraction({ data: { name: "claim", options: [{ name: "balance_id", value: "AB".repeat(36) }] } }),
    { command: "claim", balanceId: "ab".repeat(36) });
  const q = parseDiscordInteraction({ data: { name: "quest", options: [
    { name: "sponsor", value: S }, { name: "winner", value: W }, { name: "amount", value: "5" }] } });
  assert.deepEqual([q.command, q.expiryDays], ["quest", 7]);
  assert.match(parseDiscordInteraction({ data: { name: "bogus" } }).error, /unknown command/);
  const resp = discordInteractionResponse("x".repeat(3000));
  assert.equal(resp.type, 4);
  assert.equal(resp.data.content.length, 2000);
});

test("discord: slash handler + webhook poster (stub fetch, URL guard)", async () => {
  const fetchFn = stubApi({ "/api/quests": [200, { quests: [questRow], boardLink: "https://example.com/" }] });
  const resp = await handleDiscordInteraction(
    { data: { name: "quests", options: [{ name: "sponsor", value: S }] } }, { fetchFn });
  assert.equal(resp.type, 4);
  assert.match(resp.data.content, /5\.0000000 XLM/);
  assert.ok(resp.data.embeds[0].title.includes("OrbitLoot"));
  const posted = [];
  const hookFetch = async (url, opts) => {
    posted.push(url);
    return url.includes("/api/quests")
      ? { ok: true, status: 200, json: async () => ({ quests: [questRow], boardLink: "https://example.com/" }) }
      : { ok: true, status: 204, json: async () => ({}) };
  };
  const payload = await postQuestBoardToWebhook(
    "https://discord.com/api/webhooks/123/abc", { sponsor: S, fetchFn: hookFetch });
  assert.equal(payload.username, "OrbitLoot");
  assert.equal(posted.length, 2);
  await assert.rejects(
    postQuestBoardToWebhook("https://evil.example/api/webhooks/1/x", { sponsor: S, fetchFn: hookFetch }),
    /webhook URL/);
});

// ------------------------------------------------------------ widget
test("widget: shaping from real Explorer rows + HTML escaping", () => {
  const record = { id: "ab".repeat(36), amount: "5.0000000", asset: "native", sponsor: S,
    claimants: [
      { destination: W, predicate: { abs_before_epoch: String(NOW + 12 * DAY) } },
      { destination: S, predicate: { not: { abs_before_epoch: String(NOW + 12 * DAY) } } }] };
  const rows = explorerRows([record, { ...record, id: "cd".repeat(36) }], NOW);
  const shaped = shapeWidgetQuests(rows, { base: "https://example.com/app", limit: 1 });
  assert.equal(shaped.length, 1);
  assert.equal(shaped[0].claimLink, `https://example.com/app/?balance=${"ab".repeat(36)}`);
  assert.equal(shaped[0].statusLabel, "🟢 Claimable by winner");
  assert.equal(shaped[0].winnerShort, `${W.slice(0, 6)}…${W.slice(-4)}`);
  const html = widgetHtml(shaped, { title: "<script>alert(1)</script>", boardLink: "https://example.com/?sponsor=" + S });
  assert.ok(!html.includes("<script>alert"));
  assert.match(html, /5\.0000000 XLM/);
  assert.match(widgetHtml([], {}), /No open quests/);
});
