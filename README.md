# weblox-vps

Deployment wrapper that runs **[puiaiu/weblox](https://github.com/puiaiu/weblox)** on your own
VPS behind a tunnel, so it is reachable at your own domain.

Weblox is a self-hosted copy of Roblox's official browser client (`WebClientApp`). Your server
serves the client page and the engine (downloaded from Roblox's CDN at install time), and relays
the client's traffic through a Wisp/Scramjet tunnel. The relay is whitelisted to Roblox's
hosts — `roblox.com`, `rbxcdn.com`, `robloxlabs.com`, plus the CAPTCHA providers
`arkoselabs.com`, `funcaptcha.com` and the HUMAN Security hosts (`perimeterx.net`, `px-cdn.net`,
`px-cloud.net`, `pxchk.net`, `px-client.net`, `hsprotect.net`), on port 443 only. It is **not** a
general-purpose open proxy.

This repo is only the deployment layer: a pinned upstream commit, a hardened systemd unit,
reverse-proxy and tunnel configs, and scripts. The application code lives upstream.

> **Not affiliated with Roblox Corporation.** Upstream is MIT-licensed. Running an unofficial
> client against Roblox violates the Roblox Terms of Use and can get the account that signs in
> banned. Read [Risks](#risks) before you deploy.

---

## What you need

| | |
|---|---|
| OS | Debian 12+ or Ubuntu 22.04+ (x86_64 or arm64) |
| RAM | **8 GB recommended** — the WASM engine is heavy |
| Disk | ~1 GB free, 2 GB to be safe (measured: 100 MB engine + 34 MB gzip copy + 56 MB deps) |
| Network | Outbound HTTPS to `setup.rbxcdn.com`, `clientsettings.roblox.com`, and Roblox hosts |
| Domain | A hostname you control, for the tunnel |

GitHub Pages **cannot** host this. It needs a long-running Bun process and WebSocket upgrades.

---

## This repository

Public, at <https://github.com/995465698756624895295rizz/weblox-vps>. Cloning is covered once,
in [Quick start](#quick-start); this section is only about the GitHub side.

Push changes with `git push` from `main`, from a machine already signed in to GitHub. If a push
seems to hang, a credential window is probably waiting behind other windows; `gh auth setup-git`
makes git use the CLI's stored login instead of prompting.

To make it private again:

```bash
gh repo edit --visibility private --accept-visibility-change-consequences
```

GitHub Pages on a free account needs a public repository, so the shell stops publishing if you
do. The deployment exposes an instance with no login of its own, and anyone with the URL is
running code your server serves.

---

## Cloudflare Workers (no VPS)

There is a second deployment path that needs no server at all: [ninzpy/Robot](https://github.com/ninzpy/Robot)
(MIT, © 2026 ismalee972) ports weblox to a single Cloudflare Worker — `cloudflare:sockets` for the
Wisp relay, Workers Static Assets for the client, and the engine streamed from Roblox's CDN rather
than stored, so nothing approaches the per-asset size limit.

Live and public: <https://weblox-1.weblox-9954.workers.dev>, and the same app at
`weblox-2`, `weblox-3` and `weblox-4` on the same subdomain. The original Freebuff
site is <https://weblox-wsvesr.freebuff.site>.

The build also deploys straight to Cloudflare Workers. `build.sh` writes
`deploy-artifacts/weblox/wrangler.jsonc` with the four Workers, each with the same
code and assets:

```bash
bunx wrangler login
bunx wrangler deploy -c deploy-artifacts/weblox/wrangler.jsonc --env=""
bunx wrangler deploy -c deploy-artifacts/weblox/wrangler.jsonc --env weblox2
bunx wrangler deploy -c deploy-artifacts/weblox/wrangler.jsonc --env weblox3
bunx wrangler deploy -c deploy-artifacts/weblox/wrangler.jsonc --env weblox4
```

The first deploy on a new account also needs a workers.dev subdomain. Wrangler prints
the dashboard link when it is missing. The four Workers share the account's free daily
request allowance (100,000 requests), so they are four addresses, not four separate
quotas.

Anyone with the link can open the launcher. It is an unauthenticated proxy of roblox.com, so
keep the URL to people you trust — do not post it somewhere it turns into a phishing landing
page.

```bash
./deploy/workers/build.sh
```

That clones the fork at a pinned commit, applies the fixes below, builds `public/`, bundles
the worker and stages everything under `deploy-artifacts/weblox/` (gitignored). Deploy that
directory's `deploy.json` with the Sites manifest. `deploy/workers/site.txt` records the project id.

The fixes it applies:

- **Analytics beacon.** Cloudflare injects its beacon into the served HTML, and the service worker
  relays every cross-origin request, which Wisp then refuses — every page load produced a 502. The
  build adds that host to `DIRECT_HOSTS` so it loads directly, as cdnjs already did.
- **Relay sockets.** The protocol lives in `deploy/workers/wisp-core.ts`; the build installs it with
  `wisp-adapter.ts` as the fork's `src/wisp.ts`, and the local runner drives the same core over
  `Bun.connect`, so framing, the allowlist and the close reasons have one owner. A version that
  queued streams past the Worker's outbound-socket cap was tried and reverted: it did not make
  sign-in work.
- **Thumbnails.** `deploy/workers/cdn.ts` adds a `/cdnfetch` route and the service worker sends
  `*.rbxcdn.com` there. A Worker may hold only a handful of outbound sockets, so relaying a feed of
  thirty images failed every one past the first few with a 502; `fetch()` has no such cap, and the
  route refuses any host that is not Roblox's CDN.
- **Sign-in window.** Roblox answers a password sign-in from Cloudflare's addresses with a
  CAPTCHA or a two-step code that the mirror's own form cannot draw. The prompt now offers the
  site's sign-in window (`/proxy/`), which is Roblox's real login page proxied from this origin:
  it can show its CAPTCHA, and its cookie jar sits here, so the mirror adopts the session.
  Choosing **Sign in** in the account menu opens that window from the same click. When an account
  is already in use, it skips that account's `.ROBLOSECURITY` and waits for the new one the window
  sets; when signed out, it can adopt a valid cookie already in the jar. The prompt's visible button
  is the fallback when a pop-up is blocked or the prompt comes from a join. A challenge error points
  at the same button. The
  window carries the page with one ordinary Worker `fetch()` per resource through `/proxyfetch`,
  not the raw-socket Wisp relay, which fails some TLS handshakes under that page's load; a blank
  frame shows a Press Go hint instead of reloading on a timer, so this timer cannot wipe a slow CAPTCHA.
  A CAPTCHA that fails after the hold leaves its reason with Roblox and HUMAN, not in the page, so the
  window records the challenge traffic in a small panel with a **Copy** button
  (`deploy/workers/captcha-log.ts`). It never records the password or a cookie.
- **No search engines.** `deploy/workers/postbuild.sh` serves `robots.txt` and `X-Robots-Tag`, so a
  Roblox-login lookalike on this domain does not end up in an index. It injects nothing into the
  page, because the app's own sign-in works here (below).
- **Roblox's look, and laptop screens.** The fork followed the machine's dark mode and drew one
  home row. This page is roblox.com's *app* surface — search, rail, cards — which is light by
  default whatever the OS theme is; the dark roblox.com page is its signed-out marketing one, which
  this is not. So `patch.mjs` deletes the fork's own palette rather than overriding it, appends
  `deploy/workers/look.css` for Roblox's blue, the small-screen layout and the dark appearance the
  account menu offers, and renders its own short list and then the three lists `get-sorts` already
  returns, without repeating a game between rows.

**What works there, and what does not.** The launcher loads, the relay reaches `www.roblox.com`,
`js.rbxcdn.com` and `metrics.roblox.com`, Roblox's home feed renders through the proxy, and its
thumbnails are served through `/cdnfetch` instead of the relay.

**Signing in may be challenged, and the sign-in window carries the challenge.** The prompt posts to
`auth.roblox.com/v2/login` through the relay, that request leaves from Cloudflare, and Roblox answers
a challenged account with a CAPTCHA or a two-step code instead of a session. The same page, the same
account and the same request sign in without a challenge when the relay runs from an ordinary
connection (see “Run it on this machine”), so the block is the host's address, not the account.

`/proxy/` is Roblox's real login page, proxied by Scramjet from this origin. Roblox's own page
draws its CAPTCHA when one appears, and its cookie jar is in this origin's IndexedDB, so the mirror
polls it and adopts `.ROBLOSECURITY` without a copy step. Roblox's current challenge is HUMAN
Security's press-and-hold page; the relay allows its `captcha.px-cdn.net` script and the collector
hosts it reports to, so the challenge's script and client can load. The answer is still checked by
Roblox; the proxy does not bypass it. Both the challenge script and HUMAN's client now come through
the relay (`captcha.px-cdn.net/PXbf8PROpW/captcha.js` and `client.perimeterx.net/PXbf8PROpW/main.min.js`,
HTTP 200); the hold itself was not solved in testing. The panel shows where a hold stops: HUMAN's
collector reply, then `challenge/v1/continue` and the `challengeType` Roblox sends back. It opens on
that hand-off, when a challenge is visible in the page, or when Roblox names one in its
`rblx-challenge-*` headers, so a page that never asks for a challenge stays clean. On this origin
Roblox can start a challenge on load, so the panel can open on a plain sign-in page.

The account menu's **Sign in** opens the window itself; the
prompt's **Open Roblox's sign-in window** button opens it when a pop-up was blocked or a join asked
for a session. A challenge error puts the cursor on that button. Tested on the live origin and
locally: the proxied login page rendered its form, and a made-up username and password reached
`auth.roblox.com/v2/login`; Roblox answered it with its own challenge step (`chef`) and then
`challenge/v1/continue`, so the form, the CSRF retry and the challenge hand-off all work. HUMAN's
challenge worker asks for a `data:` script with `importScripts`; Scramjet rewrote it to a path on this
origin, and the Worker answered 404, so the worker never started. Scramjet now leaves `data:` and
`blob:` URLs alone, so the worker loads the script natively with no request and no length limit. The
panel's `clientError` line should no longer name an `importScripts` failure. A pasted `.ROBLOSECURITY` is still accepted: it is checked against
`users.roblox.com/v1/users/authenticated` before it is kept, a wrong one comes back as rejected, and
a real one was accepted when this build ran locally.

The sign-in window asks Roblox's page for about 240 resources, so one load spends about 220 of the
site's requests; the window and its one fallback reload are the expensive path. Carried through the
Worker's raw sockets, the connections past its socket cap failed during the TLS handshake and left
the form empty (`tls handshake eof`). The window now asks `/proxyfetch` for each resource instead:
one ordinary Worker `fetch()` per request, with the same host allowlist and a check on every
redirect.
Two limits remain. The engine asks for a 2 GiB shared
`WebAssembly.Memory` before its first frame: a browser that cannot grant it ends at "Unable to start
Roblox", and the page does not reserve that memory itself to test for it, because a reservation
outlives the object and can be what makes the engine's own allocation fail. And a join from a
session obtained through this origin has not been completed in testing; the local runner's join has.

The VPS path above, or the quick tunnel under “Run it on this machine”, is how a public address gets
a relay that leaves from an ordinary connection; this origin's relay leaves from Cloudflare's, and
that is the difference.

Neither **GitHub Pages** nor **Surge** can host either deployment. Both are static-only: no
long-running process, no WebSocket upgrades, and no way to set the `Cross-Origin-Opener-Policy` /
`Cross-Origin-Embedder-Policy` headers the WASM engine requires. Pages can, however, host a
**Scramjet shell** that embeds the deployed mirror through a proxy — see
[GitHub Pages](#github-pages-the-scramjet-shell) for what that does and does not carry.

---

## GitHub Pages: the Scramjet shell

`pages/` is a static site that embeds the live mirror through [Scramjet](https://github.com/MercuryWorkshop/scramjet).
Pages serves the shell; Scramjet's service worker rewrites the mirror and its transport carries every
request over a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) WebSocket, so the page is
reachable at a `github.io` address instead of this deployment's. Nothing is hosted on Cloudflare
Pages or Render.

```bash
cd deploy/pages && bun install && bun vendor.mjs && cd ../..
bun deploy/pages/serve.mjs            # http://127.0.0.1:8899/ — the published site, locally
```

The vendor step is what the Pages workflow runs: it copies the pinned Scramjet browser files
into `pages/vendor`, which is generated and gitignored, so a fresh clone has none until it runs.

How it is put together:

- **`pages/index.html`, `app.js`** — register the worker, wait until it controls the page (that is
  also what makes the page cross-origin isolated), then create a Scramjet frame on
  `https://weblox-wsvesr.freebuff.site/blox/` and leave it filling the window under a one-line bar.
- **`pages/sw.js`** — Scramjet's routing, plus the `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless` headers on every **HTML document** it serves. Pages
  cannot set headers, and without them the mirror's engine gets no `SharedArrayBuffer`; a service
  worker can supply them, which is what makes the engine possible on a static host at all. Other
  responses are left alone — isolation is a document policy, and rebuilding every image through the
  worker only makes them slower. `credentialless` also replaces the mirror's own `require-corp`,
  which would block third-party images inside the proxied page.
- **`pages/config.js`** — the target and the Wisp relay. `?wisp=wss://…` overrides the relay, and `?target=https://…/blox/` points the shell at another mirror, without editing the file.
- **`deploy/pages/`** — the pinned Scramjet packages (`bun install && bun vendor.mjs`, run by the
  workflow) and the local static server. `pages/vendor/` is generated and gitignored.
- **`.github/workflows/pages.yml`** — vendors those files and publishes `pages/` with the Pages
  Actions source.

**Publishing it.** In the repository, Settings → Pages → Build and deployment → Source:
**GitHub Actions**, then run the Pages workflow (or push to `main`). The site lands at
`https://<user>.github.io/weblox-vps/`; the shell derives its proxy prefix from the page's own path,
so a project site works without a custom domain. Pages on a **private** repository needs a plan that
allows it; on a free account, copy `pages/` to a public repository instead.

On the first published load, confirm the host serves `vendor/scramjet/scramjet.wasm` as
`application/wasm` — the rewriter will not instantiate from any other type, and a static host with a
wrong MIME table fails only at boot, on that origin. The shell also treats a loaded page without the
launcher's `.home` as a failure, so a relay or host error page is reported instead of painted over.

**What you are publishing.** A public `github.io` origin that proxies another site is the kind of
thing GitHub's acceptable-use policies are about, and anyone who opens devtools can point Scramjet's
frame at a URL of their own. Keep the link to people you trust, do not advertise it, and treat an
abuse report as the signal to unpublish. The mirror behind it has no login of its own either — the
Risks section applies to this origin exactly as it does to the Worker's.

**The relay.** The shell's transport reaches the network through a Wisp server, and the mirror's own
`/wisp/` cannot be it: that relay runs in the same Worker as the page it would fetch, and a Worker's
socket to its own zone is refused (`CLOSE 0x42`, measured with a hand-written Wisp client). The default
in `pages/config.js` is therefore Mercury Workshop's public demo relay
(`wss://wisp.mercurywork.shop/`), which fetches the mirror from the outside — shared, 500 kB/s per IP,
and someone else's bandwidth. A `wisp-js` instance of your own, or any Wisp-compatible server, is a
one-line change to `pages/config.js` and has no transfer cap.

There is one relay in the path by design. The launcher's own page still opens the mirror's `/wisp/` for
its Roblox traffic (it does that on any origin, which is why it needs the relay at all); through the
shell that WebSocket is itself proxied, so the mirror's relay is reached by the demo relay, not by the
browser.

**What it carries, honestly.** The launcher renders through the proxy — measured here: the home feed
with four rows and 88 cards, live player counts, thumbnails, search, the account menu's appearance
and theme rows, a game's dialog with its 768×432 art. Choosing a game and pressing **Play** moves the
proxied frame to the game's own URL and the client shell renders there ("Checking your Roblox
session…"), so the navigation a join needs survives the proxy.

**What it does not carry is a finished join.** The client then asks for a Roblox session. The
mirror's sign-in window (`/proxy/`, see the sign-in section above) is a second proxy on the mirror's
own origin; through this shell it has not been tried, and the cookie it leaves sits in that origin's
storage, not the shell's. So the engine, a 100 MB download per session through a shared 500 kB/s demo
relay, was not run through this shell. A pasted `.ROBLOSECURITY` cookie is the route on this origin,
and it was not tried here. Scramjet owns the service worker on that origin, so the mirror's own relay
cannot register there; `patch.mjs` makes it skip that step instead of throwing, and the proxy carries
the requests the relay would have carried. The engine's traffic in a proxied copy is therefore
Scramjet's, not this deployment's relay — sessions the engine starts are unproven through it.

---

## Run it on this machine

The deployed Worker relays through Cloudflare, and Roblox answers a password sign-in from there with
a CAPTCHA. Relayed from your own connection the same sign-in goes through, which is also the quickest
way to check a change before deploying it.

```bash
./deploy/workers/build.sh     # builds the page into deploy-artifacts/weblox/public/blox
bun deploy/local/run.mjs      # serves it with its own Wisp relay on 127.0.0.1:8791
```

Open `http://127.0.0.1:8791/blox/` in a browser with a desktop-class WebAssembly heap, then pick a
game or open `http://127.0.0.1:8791/blox/?placeId=<id>`. The runner also serves the sign-in window at
`http://127.0.0.1:8791/proxy/` and its `/proxyfetch` relay, so Roblox's login page loads on this
machine and its challenge script can run. Use that window when the deployed site is paused or when
Cloudflare's address is challenged: the request leaves from your connection, and it spends no Sites
requests. The press-and-hold itself is still unproven. The relay code is the Worker's own
(`deploy/workers/wisp-core.ts`, copied into the Worker build and imported here), so a local run
exercises the same session logic the deployment does. Engine files come from Roblox's CDN, the same
source the Worker streams, so nothing from the deployment runs on this origin; the relay only ever
leaves this machine for the Roblox hosts the Worker relay also allows. Signing in on the launcher and
the session check after a reload were verified here, and a join now completes: place 920587237
reached its server, ran its loading steps through `House` to `Done`, removed its loading screen and
kept running (ticks and 500 ms heartbeats a minute later). One earlier attempt lost its D3D12 device
with `E_OUTOFMEMORY` and froze that tab; reload if a tab does that, and prefer a browser with
hardware acceleration when one is available.

### A public address for it

A quick tunnel puts that same page behind an HTTPS address reachable from anywhere, while the relay
keeps leaving from this machine — so the password sign-in that Cloudflare's own addresses cannot
finish still works there:

```bash
bun deploy/local/run.mjs      # the mirror, on 127.0.0.1:8791
bun deploy/local/tunnel.mjs   # prints https://<words>.trycloudflare.com/blox/
```

`tunnel.mjs` runs `$CLOUDFLARED`, else the cloudflared in `bin/`, else `PATH`, opens a quick tunnel to
the mirror, waits until Cloudflare's edge answers 200, prints the address, and ends only when you
stop it; Ctrl-C there closes the tunnel, not the mirror. It retries over HTTP/2 only when QUIC cannot
dial, and names the two failures it can explain: cloudflared missing, and Cloudflare's HTTP 429 when
quick tunnels are requested too often from one address. The binary is gitignored — delete `bin/` to
reclaim the space.

A quick tunnel is not reserved: every run prints a new address, and the address works only while
this machine runs both processes. This is a door to the mirror, not an always-on host like the
Worker — when this desktop sleeps or the terminal closes, the address stops answering. It is
unlisted rather than private, so anyone who has it gets a client page and can sign in through this
machine; the warning about open instances applies exactly as it does to a VPS. Two tunnels can run
at once, but restarting the script repeatedly gets HTTP 429 from Cloudflare for a minute or two.

Measured over one of these addresses: the launcher rendered Roblox's live Top Trending list through
the relay, `/wisp/` upgraded with 101, the 104 MB engine streamed in 21 s (~5 MB/s), and a
deliberately wrong password came back as “Incorrect username or password” rather than a CAPTCHA —
the answer the local origin gets and the one Cloudflare's own addresses do not. The signed-in join
was not repeated over a tunnel address.

---

## Cloak
On a shared or monitored machine the tab can read as schoolwork. The account menu has a **Tab cloak**
row, and <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> opens the same screen from anywhere, including over a
running game. The screen previews the browser tab — its icon and title — while you choose: off (the
page's own title), Classes, Google Docs, Google Drive, a study guide, or a title you type. The choice
is applied as it is made, stored per browser profile and kept while it is on. Choosing Off puts the
page's own title and icon back, whichever preset was on before.

The panic key (default <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>, switchable to <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>,
<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> or a double <kbd>Esc</kbd>) opens a biology study guide over the page and
takes it away again on the same key; the screen's **Show the panic screen** button runs it too, so the
key can be tried before it is needed. It is a modal dialog, not a painted panel: the game sheet is modal
too, so an ordinary overlay would sit underneath it and leave the game visible at the moment the key
mattered. <kbd>Esc</kbd> does not dismiss it — that would reveal the page — and three quick clicks on the
guide's title close it if the key is forgotten. The launcher keeps running behind it: the guide is a
screen, not a pause, so a running game still plays audio and its timers still advance.

It changes what the tab says, not what the network sees. The page still has to load, and the address
bar still shows the host, so it is a convenience for a shared screen rather than a filter bypass. The
script is `deploy/workers/cloak.js`; `patch.mjs` copies it into the build and adds one `<script>` tag
before the launcher, so `host.js` itself is untouched.

## Appearance
The account menu's **Appearance** row switches the launcher between **Light** (the default), **Dark**,
and **System**, which follows the machine and keeps following it while the tab is open. The choice is
stored per browser profile and applied by `deploy/workers/appearance.js`, which runs in the head before
the stylesheet so a dark page never flashes white on load; the colours are in `look.css` under
`:root[data-appearance="dark"]`, and the accent picked in **Theme** still applies in either
appearance. The engine's own loading screen stays dark, because that one is Roblox's.

## Resolution
Two things happen without being asked. The engine already draws at the canvas's CSS size times the
device pixel ratio, so it follows the window, fullscreen and a display-scale change by itself. On top
of that, `deploy/workers/resolution.js` moves a render scale between 50% and 100% of the display
resolution, from the frame rate it measures. The thresholds are 45 and 57 fps, capped down for a panel
that cannot reach them: the page measures its own refresh from the median gap between frames (a 30 Hz
panel measures 30, so its thresholds become 23 and 29) and keeps the measurement, because the game
page is a new document that would otherwise measure the game it is judging. The cap is what keeps a
healthy 60 fps on a 120 Hz panel from counting as slow. It drops 15% when the worst of the last two
one-second windows is slow, and climbs 10% back after three fast windows, at most once every ten
seconds. Sampling starts only once the loading
overlay is gone, so the 100 MB engine load does not look like a machine that cannot keep up, and a
backgrounded tab is ignored entirely. Nothing runs on the launcher itself beyond one timer until the
player exists.

It reaches the canvas through the engine's own hooks rather than writing `canvas.width` behind its
back: `getEffectiveDevicePixelRatio` is wrapped to include the scale, and because the engine only
recomputes its drawing buffer when its own `ResizeObserver` has seen the canvas box change, a scale
change moves the box by one pixel and puts it back on the next frame. It re-installs the hook if the
loader ever replaces that function. The CSS size stays full-screen, so lowering the scale is the
browser upscaling a smaller image: softer, and much cheaper.

`?scale=off` disables it and `?scale=0.75` pins a scale when you open a place by URL, but starting a
game from the launcher replaces the query string, so the pin is normally set with
`window.__bloxSetResolution(0.6)` (kept in `localStorage["blox.scale"]`, so it survives the next join).
`window.__bloxSetResolution("auto")` hands it back to the frame rate, and `window.__bloxResolution`
reports `{scale, fps, engine, pinned}`.

## Speed

- **A rejoin no longer downloads the engine.** The browser revalidated `/blox/engine/*` and the
  Worker forwarded that check upstream, which answered `200` with the whole file — 104 MB for
  `WebClient.wasm` — on every join. The upstream path carries the client version, so the route now
  sends its own `ETag` and answers the check with an empty `304` (measured 104,059,139 bytes → 0).
  Caching stays `no-cache`, so a new client is still picked up at once. The pinned flags get the
  same treatment (1,452,226 bytes → 0), tagged by a fingerprint of the body itself, because flags
  change within a version and a version tag would have frozen them.
- **Feed art is now the size a card can show.** A card is 208 px; the feed asked for 768×432 and now
  asks for 480×270 — the same image, 36,984 bytes instead of 67,158. The game dialog swaps the size
  in the URL, which the CDN serves from the same hash.
- **The patcher applies every edit or fails.** It no longer decides "already applied" from a marker
  in the text — a marker once matched another edit's output and shipped half a change — and since
  the build resets the fork to its pin before patching, there is nothing to remember between runs.

## Games

Search used to return one page: Roblox answers forty games per page and hands back a token for the
next, which the launcher never asked for, so a query found thirty games however many matched. It now
walks up to four pages — 120 results, measured at about 1.8 s — and keeps the pages that answered if
one fails, failing outright only when none did.

The first row on the home page, **Good games**, is this repository's own short list
(`deploy/workers/games.json`): 26 well-known experiences, injected into `host.js` at build time, so
a clone and a build reproduce the same page. Names, creators and player counts come from Roblox's
games API on load, so the row stays current while the list stays versioned; the build refuses to run
with fewer than 20 entries or without the injected array. A search that names one of them puts the
real game first, because Roblox's ranking mixes clones and event re-uploads in beside it. The match
has to start the name or one of its words — `doors`, `blox`, `pet`, `natural disaster` — and words
that say nothing about a game (`the`, `game`, `fun`, `roblox`) are ignored, so `the` still leads with
Roblox's own first result.

## On a school Chromebook

The page is an ordinary HTTPS site that sends the two isolation headers, so ChromeOS's browser is
all it needs — no extension, no install. What it asks of the machine:

| | |
|---|---|
| Chrome | 64-bit and current. `SharedArrayBuffer` comes from the COOP/COEP headers the app sends, not from a flag. |
| Graphics | WebGL2 through ANGLE. A managed device with WebGL in its policy blocklist cannot run the engine at all. |
| Memory | The engine reserves a 2 GiB `WebAssembly.Memory` before its first frame, so a 4 GB Chromebook with many tabs open can fail there. Nothing here can lower that number, and the page deliberately does not try the allocation itself: a probe can be what makes the engine's own request fail. |
| Network | The relay needs WebSocket upgrades and outbound TLS to Roblox. Most school filters block both, and `*.trycloudflare.com` is commonly blocked outright. |

What this build does for a machine like that: the launcher defaults to light whatever the OS theme is
(roblox.com's app surface is light; only its signed-out landing page is dark) and offers Dark and
System in the account menu, the rail collapses to
a horizontal strip at 1024 px so a 1024×600 screen keeps a full-width feed, nothing scrolls
sideways, hover-only reveals are always shown on touch, and the Worker pins the engine's graphics
quality to its lowest level — `DFIntDebugFRMQualityLevelOverride` 1, which Roblox documents as
quality level 1. Measured at 1024×600 in this browser: four home rows with no repeated games, no
horizontal scroll, and Dungeon Quest still reached its title screen with the canvas at the full
1024×600.

Honest summary: on a school network this usually will not load at all, and that is the filter rather
than the client. On a Chromebook with unrestricted network and a GPU that is not blocklisted it runs
the same engine the desktop does.

## Quick start

Minimal Debian/Ubuntu images ship without git, and the installer cannot fetch it for you — it
runs only after the repo is cloned:

```bash
sudo apt-get update && sudo apt-get install -y git
```

This repo is public, so a bare `git clone` works over HTTPS. The options below are for a
private copy or a server that needs a deploy key. Pick one.

**Deploy key** — recommended for a server, read-only, revocable per machine. Generate a key if
the VPS has none, add the public half under *Settings → Deploy keys* with write access **off**,
then clone:

```bash
ssh-keygen -t ed25519 -C weblox-vps -f ~/.ssh/weblox_vps -N ''
cat ~/.ssh/weblox_vps.pub
git clone git@github.com:995465698756624895295rizz/weblox-vps.git
```

**Fine-grained token, used once** — the leading space keeps the command out of `~/.bash_history`
on shells with `HISTCONTROL=ignorespace`; the second line removes the token from `.git/config`:

```bash
 git clone https://<token>@github.com/995465698756624895295rizz/weblox-vps.git
git remote set-url origin https://github.com/995465698756624895295rizz/weblox-vps.git
```

**Public** — make it public (see [This repository](#this-repository)), then clone over HTTPS with
no credentials.

Then, as root:

```bash
cd weblox-vps
sudo ./deploy/install.sh
```

The script installs Bun, clones upstream at the pinned commit, downloads the engine, installs
`weblox.service`, and starts it on `127.0.0.1:8082`.

Confirm it is alive before exposing it:

```bash
curl -sI http://127.0.0.1:8082/blox/ | head -1     # expect: HTTP/1.1 200 OK
systemctl status weblox --no-pager
```

Then pick one of the two exposure methods below.

---

## Option A — Cloudflare Tunnel (no open ports)

Use this when the VPS has no public inbound IP, or you do not want to expose ports 80/443.

```bash
sudo ./deploy/tunnel-setup.sh blox.example.com
```

That script assumes `cloudflared` is installed ([instructions](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/))
and `cloudflared tunnel login` has been run once. It creates or reuses a tunnel named `weblox`,
renders `/etc/cloudflared/config.yml`, routes DNS, and installs the service.

It refuses to overwrite a `config.yml` it did not write, because that file may route other
services on the same host — merge the ingress entry by hand, or re-run with `FORCE=1` (a
timestamped backup is always taken first). The same is done by hand as: `cloudflared tunnel
create weblox`, copy `deploy/cloudflared/config.yml.example` with the UUID and hostname
substituted, `cloudflared tunnel route dns weblox <hostname>`, then `cloudflared service install`.

WebSockets are proxied transparently. In the Cloudflare dashboard, turn **off** Rocket Loader
and any HTML auto-minification for this hostname — they can break the WASM boot.

### Option A.1 — lock it down (strongly recommended)

Weblox has **no authentication of its own**. Anyone who reaches the URL gets a client page and
can sign in through your server. Either:

- Put the hostname behind **Cloudflare Access** (Zero Trust → Access → Applications), or
- Keep DNS private and reach it over Tailscale/WireGuard, or
- Front it with basic auth in Caddy (`basicauth`, or `basic_auth` on Caddy 2.8+).

Do not publish an open instance for other people to log into.

---

## Option B — Caddy with a real domain (ports 80/443)

Use this when the VPS has a public IP and you want Caddy to manage TLS.

```bash
sudo apt-get install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo $EDITOR /etc/caddy/Caddyfile          # set your domain
sudo systemctl reload caddy
```

Caddy obtains a certificate automatically and proxies WebSocket upgrades without extra config.
`flush_interval -1` is already set so the client's streaming responses are not buffered.

---

## Layout

```
deploy/
  install.sh                  # bootstrap a fresh VPS, idempotent
  update.sh                   # pull a new upstream commit, rebuild, restart
  tunnel-setup.sh             # Cloudflare Tunnel: config, DNS, service
  lib.sh                      # shared helpers for the three scripts
  local/run.mjs               # serve the built page with a relay on this machine
  local/tunnel.mjs            # put that page behind a public HTTPS address
  local/port.mjs              # the port both local scripts read
  weblox.service.in           # systemd unit template, rendered at install time
  Caddyfile                   # Option B reverse proxy
  cloudflared/config.yml.example   # Option A tunnel ingress
  pages/                      # GitHub Pages Scramjet shell (static; see GitHub Pages)
  pages/serve.mjs             # local static server for it
  pages/vendor.mjs            # copies the pinned Scramjet files into pages/vendor
.env.example                  # runtime settings -> /etc/weblox/weblox.env
```

`install.sh` copies `.env.example` to `/etc/weblox/weblox.env` and substitutes `HOST`/`PORT`;
that file is the single source of runtime settings and is never overwritten on re-run.
Changing `HOST` to `0.0.0.0` opens the app to the network — only do that if nothing is in front
of it.

---

## Operating it

```bash
systemctl status weblox --no-pager
journalctl -u weblox -f                 # live logs
systemctl restart weblox
```

**Update upstream:**

```bash
sudo ./deploy/update.sh                 # track upstream main
sudo ./deploy/update.sh <commit-sha>    # pin a specific commit
```

The engine is re-fetched on update because the client upload id changes; a stale
`WebClient.js` will not boot against a new `WebClient.wasm`.

**Remove everything:**

```bash
sudo systemctl disable --now weblox
sudo rm -f /etc/systemd/system/weblox.service
sudo rm -rf /opt/weblox /etc/weblox /var/lib/weblox /opt/bun
sudo userdel weblox
sudo groupdel weblox
sudo systemctl daemon-reload
```

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Blank page, console says `SharedArrayBuffer is not defined` | A proxy stripped `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy`. Do not rewrite or cache `/blox/` responses; Cloudflare Rocket Loader must be off. |
| Boots, then "engine failed to load" | Engine never fetched. Run `cd /opt/weblox && sudo -u weblox env HOME=/var/lib/weblox /opt/bun/bin/bun scripts/fetch-webblox.mjs`. |
| `fetch:webblox` fails with HTTP 403/404 | Your VPS IP or DNS is filtered from `setup.rbxcdn.com`. Check outbound HTTPS and DNS. |
| `fetch:webblox` fails immediately | The package script shells out to `node`, which is not installed; Bun is expected to supply that shim. The installer falls back to running the fetcher directly under Bun. By hand: `/opt/bun/bin/bun scripts/fetch-webblox.mjs`. |
| Service restarts in a loop | `journalctl -u weblox -n 50`. Usually a missing `bun install` or an unreadable `vendor/webblox/engine`. |
| Page loads but games never connect | WebSocket to `/wisp/` is blocked. Confirm the tunnel/reverse proxy forwards upgrades, and that the host whitelist in `server.ts` still matches Roblox's current domains. |
| OOM-killed mid-game | Under 8 GB RAM. Add swap or a bigger instance. |

---

## Risks

- **Terms of Use.** This is an unofficial client. Roblox does not support it and may suspend
  accounts that use it. Sign in with an account you can afford to lose, not your main.
- **You serve the code that people sign in with.** The Wisp relay carries TLS, so an honest
  server never sees plaintext credentials. But the operator controls the client page, the
  engine files and the relay bundle — whoever runs the server can alter them, and so could
  anyone who compromises it. Handing that to someone else is credential interception whether
  or not you intend it, which is why this should stay single-user. Keep it behind Access or
  basic auth, and only ever sign in on an instance you control.
- **The published mirror is a demo, not a way in.** <https://weblox-wsvesr.freebuff.site> is public
  and unauthenticated, and its prompt does take a Roblox username and password and forward them to
  `auth.roblox.com` (see the Workers section). Anyone with the link can use it with their own
  account, and whoever serves the page could alter the code that carries the password — so treat it
  as a demo and sign in on an instance you control.
- **Rate limits and bans.** Heavy proxied traffic may get the VPS IP flagged by Roblox.
- **Ephemeral engine.** Upstream fetches a live client build; Roblox can change or block it at
  any time and this deployment will break until upstream adapts.

## Credits

- [puiaiu/weblox](https://github.com/puiaiu/weblox) — the application (MIT)
- [Mercury Workshop](https://github.com/MercuryWorkshop) — Scramjet, Epoxy, Wisp
