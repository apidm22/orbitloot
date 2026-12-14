// OrbitLoot embeddable widget (v0.6) — a community site shows a
// sponsor's LIVE open quests, read straight from Horizon testnet.
// No mock data, no API key, no OrbitLoot server needed.
//
// Embed:
//   <div data-orbitloot-sponsor="G…SPONSOR"></div>
//   <script type="module" src="https://apidm22.github.io/orbitloot/widget.js"></script>
// Optional: data-orbitloot-base="https://your-orbitloot.example/"
//           (claim links point there; default: this script's origin)
//           data-orbitloot-limit="5"  data-orbitloot-title="Our quests"
//
// The shared quest logic (src/quest.js) is imported from the same
// origin as this script, so the widget renders exactly what the
// Quest Explorer renders — one implementation, no copy.

/** Shape Explorer rows for the widget (pure, unit-tested). */
export function shapeWidgetQuests(rows, { base, limit = 5 } = {}) {
  const baseUrl = String(base || "").replace(/\/?$/, "/");
  return (rows || []).slice(0, Math.max(1, limit)).map((q) => ({
    id: q.id,
    amount: q.amount,
    assetLabel: q.assetLabel ?? q.asset,
    statusLabel: q.statusLabel,
    expiryLabel: q.expiryLabel,
    winnerShort: q.winnerShort ?? "—",
    claimLink: `${baseUrl}?balance=${q.id}`,
  }));
}

const esc = (s) => String(s ?? "—").replace(/[&<>"]/g, (ch) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

export function widgetHtml(quests, { title = "🏆 Open quests", boardLink } = {}) {
  const items = quests.length
    ? quests.map((q) =>
      `<li style="margin:.35em 0"><a href="${esc(q.claimLink)}" target="_blank" rel="noopener">` +
      `<b>${esc(q.amount)} ${esc(q.assetLabel)}</b></a> — ${esc(q.statusLabel)}, ` +
      `${esc(q.expiryLabel)} · winner <code>${esc(q.winnerShort)}</code></li>`).join("")
    : `<li>No open quests right now.</li>`;
  return `<div style="font-family:system-ui,sans-serif;border:1px solid #8884;` +
    `border-radius:12px;padding:12px 16px;max-width:520px">` +
    `<b>${esc(title)}</b> <small>(Stellar testnet, live from Horizon)</small>` +
    `<ul style="margin:.5em 0;padding-left:1.2em">${items}</ul>` +
    (boardLink ? `<small><a href="${esc(boardLink)}" target="_blank" rel="noopener">All quests →</a></small>` : "") +
    `</div>`;
}

async function initWidget(el) {
  const sponsor = el.getAttribute("data-orbitloot-sponsor") || "";
  const scriptBase = new URL("./", import.meta.url).toString();
  const base = el.getAttribute("data-orbitloot-base") || scriptBase;
  const limit = Number(el.getAttribute("data-orbitloot-limit")) || 5;
  const title = el.getAttribute("data-orbitloot-title") || "🏆 Open quests";
  el.innerHTML = widgetHtml([], { title });
  try {
    const quest = await import(new URL("./quest.js", import.meta.url).toString());
    if (!quest.isStellarAddress(sponsor)) {
      el.innerHTML = `<p>⚠️ OrbitLoot widget: data-orbitloot-sponsor is not a valid Stellar G-address.</p>`;
      return;
    }
    const HORIZON = "https://horizon-testnet.stellar.org";
    const records = [], seen = new Set();
    let url = quest.horizonSponsorUrl(HORIZON, sponsor);
    while (url && seen.size < quest.EXPLORER_MAX_PAGES && !seen.has(url)) {
      seen.add(url);
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Horizon HTTP ${r.status}`);
      const page = await r.json();
      records.push(...(page?._embedded?.records || []));
      url = quest.nextExplorerUrl(page, HORIZON, quest.EXPLORER_PAGE_SIZE);
    }
    const rows = quest.explorerRows(records, Math.floor(Date.now() / 1000));
    el.innerHTML = widgetHtml(shapeWidgetQuests(rows, { base, limit }), {
      title, boardLink: `${String(base).replace(/\/?$/, "/")}?sponsor=${sponsor}`,
    });
  } catch (e) {
    el.innerHTML = `<p>⚠️ OrbitLoot widget: could not reach Horizon testnet (${esc(e.message)}).</p>`;
  }
}

if (typeof document !== "undefined") {
  const boot = () => document
    .querySelectorAll("[data-orbitloot-sponsor]")
    .forEach((el) => { if (!el.dataset.orbitlootInit) { el.dataset.orbitlootInit = "1"; initWidget(el); } });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
}
