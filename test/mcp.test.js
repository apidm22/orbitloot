import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { TOOLS, TOOL_NAMES, createToolCaller } from "../mcp/tools.mjs";
import { createMcpHandler, createLineHandler } from "../mcp/server.mjs";
import { DEMO_SPONSOR } from "../src/quest.js";
import { AttestationService } from "../src/attest.js";

const W = "GAXLEDY6SCGAI5Y7LRCEGHPNU34EFYVD3IZMW2RQRDHLAH7OSJWPHOWV";
const S = DEMO_SPONSOR;
const S2 = "GAZ2V5CIBUG6CL45WHWMKYG3WQM5ZDXJCPN3DKMCELUAWEHDAG7U4TAG";
const NOW = 1_700_000_000, DAY = 86400;
const BASE = "https://example.com/app/";

function record(id, sponsor, amount, expiresAtUnix) {
  return { id, amount, asset: "native", sponsor,
    claimants: [
      { destination: W, predicate: { abs_before_epoch: String(expiresAtUnix) } },
      { destination: sponsor, predicate: { not: { abs_before_epoch: String(expiresAtUnix) } } }] };
}
const DEMO_RECORDS = [
  record("aa".repeat(36), S, "5.0000000", NOW + 20 * DAY),
  record("bb".repeat(36), S, "2.0000000", NOW + 3 * DAY),
];

/** Stub Horizon fetch: sponsor lists, one balance, account sequences.
 *  No network — the live-Horizon run is a manual smoke (README), so
 *  `npm test` stays deterministic offline. */
function stubFetch({ sponsors = { [S]: DEMO_RECORDS }, accounts = { [S]: "999" } } = {}) {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    const json = (status, obj) => ({ ok: status < 300, status, json: async () => obj });
    if (u.pathname === "/claimable_balances") {
      const sponsor = u.searchParams.get("sponsor");
      const entry = sponsors[sponsor];
      if (entry instanceof Error) throw entry;
      return json(200, { _embedded: { records: entry || [] }, _links: {} });
    }
    const balance = /^\/claimable_balances\/([0-9a-f]{72})$/.exec(u.pathname);
    if (balance) {
      const found = Object.values(sponsors).flat()
        .find((r) => r && typeof r === "object" && r.id === balance[1]);
      return found ? json(200, found) : json(404, { title: "Resource Missing" });
    }
    const account = /^\/accounts\/(G[A-Z2-7]{55})$/.exec(u.pathname);
    if (account) {
      return accounts[account[1]]
        ? json(200, { sequence: accounts[account[1]] })
        : json(404, { title: "Resource Missing" });
    }
    return json(404, { title: "not stubbed" });
  };
  fetchFn.calls = calls;
  return fetchFn;
}
const caller = (opts = {}) => createToolCaller({
  fetchFn: stubFetch(), baseUrl: BASE, nowUnix: NOW, ...opts });

// ------------------------------------------------------------- protocol
test("tools/list: six tools, schemas, safety wording in descriptions", () => {
  assert.deepEqual(TOOL_NAMES, [
    "orbitloot_list_quests", "orbitloot_get_quest", "orbitloot_demo_quests",
    "orbitloot_quest_board", "orbitloot_prepare_quest",
    "orbitloot_verify_attestation",
  ]);
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.ok(tool.description.length > 40, tool.name);
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
  }
  const prepare = TOOLS.find((t) => t.name === "orbitloot_prepare_quest");
  assert.deepEqual(prepare.inputSchema.required, ["sponsor", "winner", "amount"]);
  assert.match(prepare.description, /UNSIGNED/);
  assert.match(prepare.description, /never holds sponsor keys/);
  assert.match(prepare.description, /Testnet only/);
});

test("protocol: initialize negotiation, ping, notifications, errors", async () => {
  const handle = createMcpHandler(caller());
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {},
      clientInfo: { name: "test", version: "0" } } });
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, "2025-03-26"); // echo supported
  assert.equal(init.result.serverInfo.name, "orbitloot");
  assert.equal(init.result.serverInfo.version, "0.9.0");
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  const future = await handle({ jsonrpc: "2.0", id: "x", method: "initialize",
    params: { protocolVersion: "2999-01-01" } });
  assert.equal(future.result.protocolVersion, "2025-06-18"); // ours, not theirs
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/whatever" }), null);
  assert.deepEqual((await handle({ jsonrpc: "2.0", id: 2, method: "ping" })).result, {});
  const unknown = await handle({ jsonrpc: "2.0", id: 3, method: "resources/list" });
  assert.equal(unknown.error.code, -32601);
  const noName = await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {} });
  assert.equal(noName.error.code, -32602);
  const invalid = await handle({ nope: true });
  assert.equal(invalid.error.code, -32600);
});

test("protocol: tools/call result shape + tool errors are isError results", async () => {
  const handle = createMcpHandler(caller());
  const ok = await handle({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "orbitloot_list_quests", arguments: { sponsor: S } } });
  assert.equal(ok.result.isError, false);
  assert.equal(ok.result.structuredContent.quests.length, 2);
  assert.equal(JSON.parse(ok.result.content[0].text).sponsor, S);
  const bad = await handle({ jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "orbitloot_list_quests", arguments: { sponsor: "nope" } } });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /checksum/);
  const unknownTool = await handle({ jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "orbitloot_drain_wallet", arguments: {} } });
  assert.equal(unknownTool.result.isError, true);
  assert.match(unknownTool.result.content[0].text, /unknown tool/);
});

test("protocol: line framing — blank lines ignored, bad JSON is -32700", async () => {
  const handleLine = createLineHandler(caller());
  assert.equal(await handleLine(""), null);
  assert.equal(await handleLine("   \n"), null);
  const parse = await handleLine("{not json");
  assert.equal(parse.error.code, -32700);
  assert.equal(parse.id, null);
  const ping = await handleLine('{"jsonrpc":"2.0","id":7,"method":"ping"}');
  assert.deepEqual(ping, { jsonrpc: "2.0", id: 7, result: {} });
});

// ---------------------------------------------------------------- tools
test("list_quests + demo_quests: live-shape rows, stats, links, filters", async () => {
  const fetchFn = stubFetch();
  const call = caller({ fetchFn });
  const listed = await call("orbitloot_list_quests", { sponsor: S });
  assert.equal(listed.network, "testnet");
  assert.equal(listed.stats.open, 2);
  assert.deepEqual(listed.stats.totalLocked, [{ asset: "XLM", label: "XLM", amount: "7" }]);
  // Soonest expiry first (bb expires in 3d, aa in 20d).
  assert.deepEqual(listed.quests.map((q) => q.id), ["bb".repeat(36), "aa".repeat(36)]);
  assert.equal(listed.quests[0].claimLink, `${BASE}?balance=${"bb".repeat(36)}`);
  assert.match(listed.quests[0].explorerLink, /stellar\.expert\/explorer\/testnet/);
  assert.equal(listed.boardLink, `${BASE}?sponsor=${S}`);
  const claimable = await call("orbitloot_list_quests", { sponsor: S, filter: "claimable" });
  assert.equal(claimable.quests.length, 2);
  const expired = await call("orbitloot_list_quests", { sponsor: S, filter: "expired" });
  assert.equal(expired.quests.length, 0);
  await assert.rejects(call("orbitloot_list_quests", { sponsor: S, filter: "bogus" }), /filter/);
  await assert.rejects(call("orbitloot_list_quests", {}), /checksum/);

  const demo = await call("orbitloot_demo_quests", {});
  assert.equal(demo.demo, true);
  assert.equal(demo.sponsor, DEMO_SPONSOR);
  assert.equal(demo.quests.length, 2);
  assert.ok(fetchFn.calls.some((u) => u.includes(`sponsor=${DEMO_SPONSOR}`)));
});

test("get_quest: found quest + claimed/gone is data, not an error", async () => {
  const call = caller();
  const found = await call("orbitloot_get_quest", { balanceId: "AA".repeat(36) });
  assert.equal(found.found, true);
  assert.equal(found.quest.amount, "5.0000000");
  assert.equal(found.quest.state, "claimable-by-winner");
  assert.equal(found.quest.winner, W);
  const gone = await call("orbitloot_get_quest", { balanceId: "ff".repeat(36) });
  assert.deepEqual([gone.found, gone.state], [false, "claimed"]);
  await assert.rejects(call("orbitloot_get_quest", { balanceId: "xyz" }), /72-hex/);
});

test("quest_board: aggregates sponsors, isolates failures, discloses curation", async () => {
  const fetchFn = stubFetch({ sponsors: {
    [S]: DEMO_RECORDS,
    [S2]: [record("cc".repeat(36), S2, "7.0000000", NOW + 10 * DAY)],
  } });
  const call = caller({ fetchFn, sponsors: [
    { address: S, label: "Demo" }, { address: S2, label: "Other" }] });
  const board = await call("orbitloot_quest_board", {});
  assert.equal(board.curated, true);
  assert.match(board.disclosure, /no global claimable-balance list/);
  assert.equal(board.stats.sponsors, 2);
  assert.equal(board.stats.open, 3);
  assert.deepEqual(board.quests.map((q) => q.id),
    ["bb".repeat(36), "cc".repeat(36), "aa".repeat(36)]);
  assert.equal(board.quests[1].sponsorLabel, "Other");
  assert.deepEqual(board.errors, []);

  const partial = caller({
    fetchFn: stubFetch({ sponsors: { [S]: DEMO_RECORDS, [S2]: new Error("Horizon HTTP 503") } }),
    sponsors: [{ address: S, label: "Demo" }, { address: S2, label: "Other" }],
  });
  const degraded = await partial("orbitloot_quest_board", {});
  assert.equal(degraded.quests.length, 2); // board survives one sponsor failing
  assert.equal(degraded.errors.length, 1);
  assert.match(degraded.errors[0].error, /503/);

  const down = caller({
    fetchFn: stubFetch({ sponsors: { [S]: new Error("ECONNREFUSED") } }),
    sponsors: [{ address: S, label: "Demo" }],
  });
  await assert.rejects(down("orbitloot_quest_board", {}), /every curated sponsor/);
});

test("prepare_quest: unsigned XDR, exact escrow, zero signatures", async () => {
  const call = caller();
  const prepared = await call("orbitloot_prepare_quest",
    { sponsor: S, winner: W, amount: "5", expiryDays: 7 });
  assert.equal(prepared.unsigned, true);
  assert.equal(prepared.network, "testnet");
  assert.match(prepared.summary, /Lock 5\.0000000 XLM/);
  assert.equal(prepared.links.sponsorBoard, `${BASE}?sponsor=${S}`);
  const tx = TransactionBuilder.fromXDR(prepared.unsignedXdr, Networks.TESTNET);
  assert.equal(tx.signatures.length, 0); // sponsor signs — the agent cannot
  assert.equal(tx.source, S);
  const op = tx.operations[0];
  assert.equal(op.type, "createClaimableBalance");
  assert.deepEqual(op.claimants.map((c) => c.destination), [W, S]);
  assert.equal(Number(op.claimants[0].predicate.absBefore), NOW + 7 * DAY);
  assert.equal(op.claimants[1].predicate.type, "claimPredicateNot");
});

test("prepare_quest: bad input + unfunded sponsor rejected clearly", async () => {
  const call = caller();
  await assert.rejects(
    call("orbitloot_prepare_quest", { sponsor: S, winner: S, amount: 5 }), /differ/);
  await assert.rejects(
    call("orbitloot_prepare_quest", { sponsor: S, winner: W, amount: 99999 }), /cap/);
  await assert.rejects(
    call("orbitloot_prepare_quest", { sponsor: S, winner: W, amount: 5, expiryDays: 400 }),
    /365/);
  // S2 has no stub account => Horizon 404 => "fund it first", not a bare error.
  await assert.rejects(
    call("orbitloot_prepare_quest", { sponsor: S2, winner: W, amount: 5 }),
    /fund it first/);
});

test("verify_attestation: pinned valid, unpinned fail-closed, tamper/expiry", async () => {
  const service = new AttestationService(Keypair.random());
  const attestation = service.sign(
    { game: "star-catch", level: 1, score: 12, winner: W, bind: "lock-test1" }, NOW);
  const call = caller();

  const pinned = await call("orbitloot_verify_attestation", {
    attestation, expectedAttester: service.attester,
    expectedWinner: W, expectedBind: "lock-test1" });
  assert.equal(pinned.valid, true);
  assert.equal(pinned.reason, null);
  assert.equal(pinned.fields.winner, W);
  assert.equal(pinned.nonceConsumed, false); // check only, by design
  assert.match(pinned.note, /consume:true/);

  const unpinned = await call("orbitloot_verify_attestation", { attestation });
  assert.equal(unpinned.valid, false); // signature alone is not trust
  assert.equal(unpinned.checks.signatureValid, true);
  assert.match(unpinned.reason, /not pinned/);

  const wrongPin = await call("orbitloot_verify_attestation",
    { attestation, expectedAttester: S });
  assert.equal(wrongPin.valid, false);
  assert.match(wrongPin.reason, /unknown attester/);

  const tampered = await call("orbitloot_verify_attestation", {
    attestation: { ...attestation, payload: attestation.payload.replace("score=12", "score=13") },
    expectedAttester: service.attester });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.checks.signatureValid, false);

  const stale = service.sign(
    { game: "memory-match", level: 1, score: 6, winner: W }, NOW - 3600);
  const expired = await call("orbitloot_verify_attestation",
    { attestation: stale, expectedAttester: service.attester });
  assert.equal(expired.valid, false);
  assert.match(expired.reason, /expired/);

  // Server-wide pin via deps (ORBITLOOT_ATTESTER in server.mjs).
  const envPinned = caller({ expectedAttester: service.attester });
  assert.equal((await envPinned("orbitloot_verify_attestation", { attestation })).valid, true);
  await assert.rejects(
    call("orbitloot_verify_attestation", { attestation: { payload: "x" } }),
    /attestation must be/);
});

// ---------------------------------------------------------- stdio smoke
test("stdio smoke: spawn server, initialize + tools/list + tools/call", async () => {
  // Local stub Horizon over real HTTP, so the spawned server exercises
  // genuine stdio framing + fetch without depending on the network.
  const horizon = createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    res.writeHead(200, { "content-type": "application/json" });
    if (u.pathname === "/claimable_balances" &&
        u.searchParams.get("sponsor") === DEMO_SPONSOR) {
      // Records relative to real now, so states are claimable.
      const at = Math.floor(Date.now() / 1000);
      res.end(JSON.stringify({ _embedded: { records: [
        record("dd".repeat(36), S, "9.0000000", at + 20 * DAY)] }, _links: {} }));
    } else {
      res.end(JSON.stringify({ _embedded: { records: [] }, _links: {} }));
    }
  });
  await new Promise((resolve) => horizon.listen(0, "127.0.0.1", resolve));
  const port = horizon.address().port;
  const child = spawn(process.execPath, ["mcp/server.mjs"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, ORBITLOOT_HORIZON: `http://127.0.0.1:${port}` },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; });
  try {
    const responses = [];
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`stdio smoke timed out; stderr: ${stderr}`)), 10000);
      let buffer = "";
      child.stdout.on("data", (d) => {
        buffer += d;
        let i;
        while ((i = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
          if (line.trim()) responses.push(JSON.parse(line));
          if (responses.length === 3) { clearTimeout(timer); resolve(); }
        }
      });
      child.on("error", reject);
    });
    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {},
        clientInfo: { name: "smoke", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" }); // no response
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "orbitloot_list_quests", arguments: { sponsor: DEMO_SPONSOR } } });
    await done;
    assert.deepEqual(responses.map((r) => r.id), [1, 2, 3]);
    assert.equal(responses[0].result.serverInfo.name, "orbitloot");
    assert.deepEqual(responses[1].result.tools.map((t) => t.name), TOOL_NAMES);
    const listed = responses[2].result.structuredContent;
    assert.equal(responses[2].result.isError, false);
    assert.equal(listed.sponsor, DEMO_SPONSOR);
    assert.equal(listed.quests.length, 1);
    assert.equal(listed.quests[0].amount, "9.0000000");
    assert.equal(listed.quests[0].state, "claimable-by-winner");
    assert.match(stderr, /OrbitLoot MCP server/); // logs on stderr, not stdout
  } finally {
    child.stdin.end();
    child.kill();
    horizon.close();
  }
});
