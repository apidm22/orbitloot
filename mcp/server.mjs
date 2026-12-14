#!/usr/bin/env node
// OrbitLoot MCP server — zero-dependency Model Context Protocol over
// stdio (newline-delimited JSON-RPC 2.0). Hand-rolled framing, no MCP
// SDK: initialize / notifications/initialized / ping / tools/list /
// tools/call, which is the whole surface a tools-only server needs.
//
//   node mcp/server.mjs          # or: npm run mcp
//
// stdout is the protocol channel — every log line goes to stderr.
// Env (all optional): ORBITLOOT_HORIZON (testnet Horizon override,
// e.g. a local stub), ORBITLOOT_BASE_URL (deep-link base),
// ORBITLOOT_ATTESTER (pin the win-attester key for
// orbitloot_verify_attestation). No secrets are read or needed:
// tools prepare UNSIGNED testnet XDR; sponsors sign themselves.
// Client config snippets: mcp/README.md.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { TOOLS, createToolCaller, VERSION, NETWORK } from "./tools.mjs";
import { normalizeBaseUrl } from "../src/agent.js";
import { isStellarAddress } from "../src/quest.js";

export const SERVER_INFO = { name: "orbitloot", version: VERSION };
export const SUPPORTED_PROTOCOL_VERSIONS =
  ["2025-06-18", "2025-03-26", "2024-11-05"];
export const INSTRUCTIONS =
  "OrbitLoot quest escrow on Stellar testnet (no real funds). List/inspect open " +
  "quests live from Horizon, aggregate the curated quest board, and prepare " +
  "UNSIGNED quest-lock transactions — the sponsor signs in Freighter/Stellar " +
  "Lab; this server never holds keys. After a prepared lock is submitted, " +
  "orbitloot_list_quests shows it with its claim link.";

/**
 * One JSON-RPC message -> response object, or null for notifications
 * (no id => no response, per JSON-RPC/MCP). Pure apart from the tool
 * caller, so tests drive it without spawning a process.
 */
export function createMcpHandler(callTool) {
  if (typeof callTool !== "function") throw new Error("callTool is required");
  const reply = (id, result) => ({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg) ||
        typeof msg.method !== "string") {
      return fail(msg?.id ?? null, -32600, "invalid request: expected a JSON-RPC object with a method");
    }
    const isNotification = msg.id === undefined || msg.id === null;
    const id = isNotification ? null : msg.id;
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};

    switch (msg.method) {
      case "initialize": {
        const requested = params.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
        return reply(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return null; // notifications never get a response
      case "ping":
        return isNotification ? null : reply(id, {});
      case "tools/list":
        return reply(id, { tools: TOOLS });
      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string" || !name) {
          return fail(id, -32602, "tools/call requires params.name");
        }
        try {
          const data = await callTool(name, params.arguments ?? {});
          return reply(id, {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            structuredContent: data,
            isError: false,
          });
        } catch (e) {
          // Tool-execution errors are results with isError (MCP spec),
          // so the calling agent sees the message and can self-correct
          // (bad checksum, unfunded sponsor, Horizon down, ...).
          return reply(id, {
            content: [{ type: "text", text: `Error: ${e.message || String(e)}` }],
            isError: true,
          });
        }
      }
      default:
        return isNotification
          ? null
          : fail(id, -32601, `method not found: ${msg.method}`);
    }
  };
}

/** One stdin line -> response object or null. Blank lines are ignored;
 *  unparseable lines get a JSON-RPC parse error (-32700), and the
 *  server keeps serving subsequent lines. */
export function createLineHandler(callTool) {
  const handleMessage = createMcpHandler(callTool);
  return async function handleLine(line) {
    const trimmed = String(line).trim();
    if (!trimmed) return null;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return { jsonrpc: "2.0", id: null,
        error: { code: -32700, message: "parse error: line is not valid JSON" } };
    }
    return handleMessage(msg);
  };
}

function main() {
  const expectedAttester = process.env.ORBITLOOT_ATTESTER || undefined;
  if (expectedAttester && !isStellarAddress(expectedAttester)) {
    console.error("ORBITLOOT_ATTESTER is not a valid Stellar G-address (checksum) — refusing to start");
    process.exit(1);
  }
  let baseUrl;
  try {
    baseUrl = process.env.ORBITLOOT_BASE_URL
      ? normalizeBaseUrl(process.env.ORBITLOOT_BASE_URL) : undefined;
  } catch (e) {
    console.error(`ORBITLOOT_BASE_URL invalid: ${e.message} — refusing to start`);
    process.exit(1);
  }
  let callTool;
  try {
    callTool = createToolCaller({
      horizon: process.env.ORBITLOOT_HORIZON || undefined,
      baseUrl, expectedAttester,
    });
  } catch (e) {
    console.error(`OrbitLoot MCP server cannot start: ${e.message}`);
    process.exit(1);
  }
  const handleLine = createLineHandler(callTool);
  console.error(
    `OrbitLoot MCP server v${VERSION} (${NETWORK}) on stdio — ` +
    `${TOOLS.length} tools: ${TOOLS.map((t) => t.name).join(", ")}`);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  // Handle lines sequentially: a slow Horizon call must not let a
  // later response overtake an earlier one on the wire.
  let queue = Promise.resolve();
  rl.on("line", (line) => {
    queue = queue.then(async () => {
      const response = await handleLine(line);
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    }).catch((e) => console.error(`OrbitLoot MCP handler error: ${e.message}`));
  });
  rl.on("close", () => queue.then(() => process.exit(0)));
}

const isMain = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
