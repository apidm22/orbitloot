# Hosting the OrbitLoot demo (free, static)

The demo is a static bundle — no server required for judges to click and play:

```bash
npm install
npm run build:static     # writes dist-static/ (index.html + quest.js + vendor SDK)
```

What works on a static host: both games, live Horizon quest lookup,
`?balance=<id>` shareable claim links, `?sponsor=<G…>` sponsor quest list,
and Freighter/Varial lock/claim signing (the SDK bundle is included).
What does **not** work statically: server-signed win attestation
(`POST /api/attest` needs `npm run serve`) — the page says so clearly
instead of failing silently. That trade-off is deliberate: a click-and-play
link for judges, full flow from the repo.

Verified locally by serving `dist-static/` with a plain static file server
(no Node app server): page loads, Horizon lookup returns live testnet
quest state, attestation button shows the static-mode explanation.

## Free options (pick one — each needs the repo owner's own account)

None of these can be created by an agent on someone else's behalf; the
account + deploy click is the owner's step (~5 minutes each). No payment
method is required for any of them at this size (~900 KB bundle).

1. **GitHub Pages** (simplest once the public repo exists)
   - Push the repo, then either commit `dist-static/` to a `gh-pages`
     branch or use Settings → Pages → "Deploy from a branch".
   - Note: `dist-static/` is gitignored by default; for Pages either
     remove it from `.gitignore` on the deploy branch or use a GitHub
     Action that runs `npm run build:static` and publishes the folder.
   - URL shape: `https://<user>.github.io/<repo>/`
2. **Netlify Drop** — drag the `dist-static/` folder onto
   https://app.netlify.com/drop (free account). Instant URL; redeploy by
   dragging again or connecting the repo (build command
   `npm run build:static`, publish directory `dist-static`).
3. **Vercel** — import the repo (free account), framework preset "Other",
   build command `npm run build:static`, output directory `dist-static`.
4. **Cloudflare Pages** — connect repo (free account), build command
   `npm run build:static`, output directory `dist-static`.

## After deploying

- Put the URL in the README (top) and in the DoraHacks BUIDL "demo" field.
- Deep-link the live demo quest in the submission, e.g.
  `https://<host>/?balance=<live-demo-balance-id>` so judges land directly
  on a real claimable-by-winner quest.
- Remember the attestation caveat above when describing the hosted demo:
  signed wins need the repo server; everything on-chain is live either way.

## No-account deploys?

Checked during packaging: the well-known "deploy without signup" routes
either require an account to keep the URL alive beyond a short preview
window or require payment/a card. Rather than ship a link that dies during
judging, this project stops at ready-to-deploy (this file) — the owner
picks one option above and the demo is live in minutes.
