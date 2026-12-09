#!/usr/bin/env bash
# Build the Cloudflare Workers variant of weblox into deploy-artifacts/weblox.
#
#   ./deploy/workers/build.sh
#
# Upstream is https://github.com/ninzpy/Robot (MIT, (c) 2026 ismalee972), pinned
# below. The output is gitignored: only this script, the pin and the manifest are
# source. Deploy with the Sites manifest it writes.
set -euo pipefail

FORK_REPO="${FORK_REPO:-https://github.com/ninzpy/Robot.git}"
# Pinned to the commit this deployment was built and verified against.
FORK_COMMIT="${FORK_COMMIT:-8422d848a63ae5068ad9de4aae64c2622d532c55}"
COMPAT_DATE="2025-09-01"
WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/weblox-workers}"
SELF_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SITE_DIR="$(cd -- "${SELF_DIR}/../.." && pwd)/deploy-artifacts/weblox"

log() { printf '\033[1;34m[workers]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[workers]\033[0m %s\n' "$*" >&2; exit 1; }

command -v bun >/dev/null 2>&1 || die "bun is required"
command -v git >/dev/null 2>&1 || die "git is required"

if [[ -d "${WORK_DIR}/.git" ]]; then
	log "reusing ${WORK_DIR}"
	git -C "${WORK_DIR}" fetch --quiet origin || true
else
	log "cloning ${FORK_REPO}"
	rm -rf "${WORK_DIR}"
	git clone --quiet "${FORK_REPO}" "${WORK_DIR}"
fi
git -C "${WORK_DIR}" checkout --quiet --detach "${FORK_COMMIT}" \
	|| die "cannot check out ${FORK_COMMIT}"
# The patch below edits the tree in place, so a reused clone is reset first: a second build
# on a patched tree would otherwise run against edits from the last one.
git -C "${WORK_DIR}" reset --hard --quiet "${FORK_COMMIT}" \
	|| die "cannot reset ${WORK_DIR} to ${FORK_COMMIT}"
log "fork at $(git -C "${WORK_DIR}" rev-parse --short HEAD)"

cd "${WORK_DIR}"

log "patching the service worker and worker routes"
bun "${SELF_DIR}/patch.mjs" "${WORK_DIR}"
grep -q 'static.cloudflareinsights.com' webblox/sw.js \
	|| die "beacon patch did not apply — sw.js changed upstream?"
grep -q 'cdnfetch' src/worker.ts \
	|| die "cdn route did not apply — worker.ts changed upstream?"
# The launcher is light unless Appearance says otherwise; the strip above removes the
# fork's dark palette and fails silently if the media query is renamed, so check both
# the strip and that the appearance layer made it in.
! grep -q 'prefers-color-scheme' webblox/host.css \
	|| die "the dark palette survived the strip — host.css changed upstream?"
grep -q 'roblox look + small screens' webblox/host.css \
	|| die "the look layer did not apply — host.css changed upstream?"
grep -q 'publicTrendingRows' webblox/host.js \
	|| die "the three-row home did not apply — host.js changed upstream?"
grep -q 'const CURATED_GAMES = \[' webblox/host.js \
	|| die "the curated games list did not get injected — games.json or host.js changed?"
test "$(grep -o '"universeId":"' webblox/host.js | wc -l)" -ge 20 \
	|| die "fewer than 20 curated games reached the page"
grep -q 'nextPageToken' webblox/host.js \
	|| die "search does not walk the next page — host.js changed upstream?"
grep -q 'searchGames(query, 120)' webblox/host.js \
	|| die "the search result limit did not apply"
grep -q 'if (!navigator.serviceWorker) return;' webblox/host.js \
	|| die "the proxied-page worker guard did not apply — host.js changed upstream?"
grep -q 'if (navigator.serviceWorker) navigator.serviceWorker.addEventListener' webblox/host.js \
	|| die "the relay-listener guard did not apply — host.js changed upstream?"
grep -q 'src="appearance.js"' webblox/index.html \
	|| die "the appearance script is not loaded before the stylesheet — index.html changed upstream?"
test -s webblox/appearance.js \
	|| die "the appearance script did not get copied"
grep -q 'id="appearance-select"' webblox/host.js \
	|| die "the appearance picker did not reach the account menu — host.js changed upstream?"
grep -q 'data-appearance="dark"' webblox/host.css \
	|| die "the dark palette did not reach the stylesheet"
for part in ':root\[data-appearance="dark"\] .home {' ':root\[data-appearance="dark"\] .account-menu {' ':root\[data-appearance="dark"\] .game-dialog,' ':root\[data-appearance="dark"\] dialog#cloak-ui {'; do
	grep -q "$part" webblox/host.css \
		|| die "one dark area did not apply ($part) — look.css changed upstream?"
done
grep -q 'src="cloak.js"' webblox/index.html \
	|| die "the cloak script is not loaded — index.html changed upstream?"
test -s webblox/cloak.js \
	|| die "the cloak script did not get copied"
grep -q 'src="resolution.js"' webblox/index.html \
	|| die "the resolution script is not loaded — index.html changed upstream?"
test -s webblox/resolution.js \
	|| die "the resolution script did not get copied"
grep -q 'function notModified(' src/engine.ts \
	|| die "the 304 helper did not apply — engine.ts changed upstream?"
grep -q 'etag: tag,' src/engine.ts \
	|| die "the engine response still carries the upstream ETag — the header edit was skipped"
grep -q 'etag: flagsTag' src/engine.ts \
	|| die "the flags response carries no ETag — the header edit was skipped"
grep -q 'fingerprint(body)' src/engine.ts \
	|| die "the flags tag is not the body — a version tag would freeze live settings"
! grep -q 'pinnedAt' src/engine.ts \
	|| die "a timestamp is back in the flags body, so its tag cannot describe the bytes"
grep -q 'size=480x270' webblox/host.js \
	|| die "the feed thumbnail size did not apply — host.js changed upstream?"
grep -q 'game.thumb.replace(small, "%2F768%2F432%2F")' webblox/host.js \
	|| die "the dialog art upgrade did not apply — host.js changed upstream?"
grep -q '/cdnfetch?url=${encodeURIComponent(image.imageUrl)}' webblox/host.js \
	|| die "the thumbnail route did not apply — host.js changed upstream?"
grep -q 'challengeError' webblox/host.js \
	|| die "the sign-in challenge handling did not apply — host.js changed upstream?"
grep -q 'class="start"><button type="button" class="proxy"' webblox/host.js \
	|| die "the sign-in window button is not visible — host.js changed upstream?"
grep -q 'proxy-note' webblox/host.js \
	|| die "the sign-in window note did not apply — host.js changed upstream?"
grep -q 'It is the real Roblox login page' webblox/host.js \
	|| die "the sign-in window copy did not apply — host.js changed upstream?"
grep -q 'https://www.roblox.com/login' webblox/host.js \
	|| die "the native Roblox sign-in hint did not apply — host.js changed upstream?"
grep -q 'function signInTransport(): SignInTransport' proxy/main.ts \
	|| die "the sign-in fetch transport did not apply — proxy/main.ts changed upstream?"
grep -q 'const transport = signInTransport()' proxy/main.ts \
	|| die "the sign-in window does not use signInTransport"
grep -q 'const socketsReady = sockets.init()' proxy/main.ts \
	|| die "the sign-in WebSocket engine still starts after the first socket"
grep -q 'await transport.init()' proxy/main.ts \
	|| die "the WebSocket engine is not ready before the first frame"
grep -q 'sourcemaps: false' proxy/main.ts \
	|| die "the sign-in page still injects worker source maps"
grep -q 'start.classList.add("attention")' webblox/host.js \
	|| die "a challenged sign-in does not point at the window button"
grep -q 'throw challengeError(work.next)' webblox/host.js \
	|| die "the login challenge does not raise challengeError"
grep -q 'throw challengeError(challenge.type)' webblox/host.js \
	|| die "the continue challenge does not raise challengeError"
grep -q "Open Roblox's sign-in window" webblox/host.js \
	|| die "the sign-in window button label did not apply"
grep -q 'function signInWindow' webblox/host.js \
	|| die "the sign-in window is not opened from the account menu"
grep -q 'askForSession(expired, launched = null, ignore = null)' webblox/host.js \
	|| die "the sign-in prompt does not take the menu's window"
grep -q 'pendingSignInWindow' webblox/host.js \
	|| die "the menu's window is not reused by the prompt"
grep -q 'askForSession(previousSession !== null, launched, baseline)' webblox/host.js \
	|| die "the account menu does not skip the current jar cookie"
grep -q 'const baseline = sessionAvailable ? await proxySession() : null;' webblox/host.js \
	|| die "the baseline is not limited to a signed-in mirror"
grep -q 'function trySession(value, manual, restore = null)' webblox/host.js \
	|| die "a rejected candidate can wipe the active session"
grep -q 'trySession(value, false, { value: previous, manual: previousManual })' webblox/host.js \
	|| die "the sign-in wait does not restore the active session"
grep -q 'failures >= 3' webblox/host.js \
	|| die "a persistent validation error retries once a second forever"
grep -q 'value === ignore' webblox/host.js \
	|| die "the sign-in wait does not ignore the baseline cookie"
grep -q 'waitForProxySession(stopped, ignore, opened ? popup : null)' webblox/host.js \
	|| die "the sign-in prompt does not pass the baseline and popup to the wait"
grep -q 'The sign-in window closed before Roblox finished.' webblox/host.js \
	|| die "a closed sign-in window reports a timeout"
grep -q 'failures >= 3' webblox/host.js \
	|| die "a persistent validation error retries once a second forever"
grep -q '/proxyfetch' proxy/main.ts \
	|| die "the sign-in window does not use /proxyfetch"
test -s proxy/captcha-log.ts \
	|| die "the CAPTCHA log did not get copied"
cat > proxy/redact-check.mjs <<'JS'
import { answerPreview } from "./captcha-log.ts";
const body = '{"cvalue":"someone","password":"secret"}';
const out = answerPreview(body);
if (out.includes("someone") || out.includes("secret") || !out.includes("[redacted]")) {
  console.error("redaction failed:", out);
  process.exit(1);
}
JS
bun proxy/redact-check.mjs || die "the CAPTCHA log can copy the account name"
rm -f proxy/redact-check.mjs
grep -q 'const watched = method !== "HEAD" && captchaTraffic(remote);' proxy/main.ts \
	|| die "the CAPTCHA log does not watch the sign-in traffic"
grep -q 'noteCaptcha(method, remote.href, status, sent, answer, list);' proxy/main.ts \
	|| die "the CAPTCHA answer is not recorded"
grep -q 'armCaptchaLog();' proxy/main.ts \
	|| die "the CAPTCHA log panel is not armed"
human_hosts='perimeterx\.net|px-cdn\.net|px-cloud\.net|pxchk\.net|px-client\.net|hsprotect\.net'
grep -qF "$human_hosts" src/wisp-core.ts \
	|| die "the HUMAN Security captcha hosts are not allowed"
grep -qF "$human_hosts" proxy/main.ts \
	|| die "the sign-in address bar does not allow the HUMAN Security captcha hosts"
grep -q 'The login page did not finish loading. Press Go to load it again.' proxy/main.ts \
	|| die "the blank login hint did not apply — proxy/main.ts changed upstream?"
! grep -q 'setTimeout(retryBlank' proxy/main.ts \
	|| die "a timer still reloads the sign-in frame and can wipe a CAPTCHA"
test -s src/fetchproxy.ts \
	|| die "the /proxyfetch route did not get copied"
grep -q 'handleProxyFetch' src/worker.ts \
	|| die "the /proxyfetch route did not apply — worker.ts changed upstream?"
cat > src/header-check.mjs <<'JS'
import { parseHeaderList } from "./fetchproxy.ts";
const b64 = (text) => Buffer.from(text).toString("base64");
const bad = [
  JSON.stringify([["x-test", "a" + String.fromCharCode(13, 10) + "b"]]),
  JSON.stringify([["bad name", "x"]]),
  JSON.stringify([["x-test", "a" + String.fromCharCode(0) + "b"]]),
  "{",
  JSON.stringify({ x: 1 }),
  JSON.stringify([["x-test"]]),
];
for (const text of bad) {
  if (parseHeaderList(b64(text)) !== null) {
    console.error("accepted:", JSON.stringify(text));
    process.exit(1);
  }
}
const ok = parseHeaderList(b64(JSON.stringify([["x-ok", "fine"]])));
if (!ok || ok.length !== 1 || ok[0][0] !== "x-ok") process.exit(1);
JS
bun src/header-check.mjs || die "the relay accepts invalid header names or values"
rm -f src/header-check.mjs
grep -q 'parseHeaderList(headerText)' src/fetchproxy.ts 	|| die "the relay handler skips the header check"
cat > src/origin-check.mjs <<'JS'
import { originRefused } from "./wisp-core.ts";
if (!originRefused("https://a.example/wisp/", "https://b.example")) process.exit(1);
if (!originRefused("https://a.example/wisp/", "https://a.example:8443")) process.exit(1);
if (originRefused("https://a.example/wisp/", "https://a.example")) process.exit(1);
if (originRefused("https://a.example/wisp/", null)) process.exit(1);
JS
bun src/origin-check.mjs || die "the Wisp relay accepts a foreign origin"
rm -f src/origin-check.mjs
grep -q 'originRefused(request.url' src/wisp.ts 	|| die "the Wisp handler skips the origin check"
grep -q 'allowedTarget(target, ALLOWED_HOST)' src/fetchproxy.ts \
	|| die "the /proxyfetch target lost the shared allowlist"
grep -q 'allowedTarget(next, ALLOWED_HOST)' src/fetchproxy.ts \
	|| die "a /proxyfetch redirect skips the shared allowlist"
grep -q 'allowedTarget(target, ALLOWED)' src/cdn.ts \
	|| die "/cdnfetch does not use the shared allowlist"
grep -q 'AbortSignal.timeout' src/cdn.ts \
	|| die "/cdnfetch has no timeout"
grep -q 'max-age' src/fetchproxy.ts \
	|| die "the relay jar ignores cookie expiry"
grep -q 'proxyAssetPath' src/worker.ts \
	|| die "the worker asset route did not apply — worker.ts changed upstream?"
test -s src/proxy-asset.ts \
	|| die "the proxy asset helper did not get copied"
grep -q 'The description could not be loaded here.' webblox/host.js \
	|| die "the description fallback did not apply — host.js changed upstream?"
grep -q 'async function relayed(' webblox/host.js \
	|| die "the launcher's HTTP did not move to /proxyfetch — host.js changed upstream?"
! grep -q 'await transport;' webblox/host.js \
	|| die "the Wisp boot gate survived — host.js changed upstream?"
grep -q 'function framedSignIn' webblox/host.js \
	|| die "the framed sign-in layer did not apply — host.js changed upstream?"
grep -q 'openSignInLayer' webblox/host.js \
	|| die "the framed sign-in layer is not a singleton — host.js changed upstream?"
grep -q 'AbortSignal.timeout' webblox/host.js \
	|| die "the /proxyfetch timeout did not apply — host.js changed upstream?"
grep -q 'publickey-credentials-get' proxy/index.html \
	|| die "the sign-in frame lost the passkey permission — proxy/index.html changed upstream?"
! grep -q 'API_HOST' webblox/sw.js \
	|| die "the service worker's own API shortcut came back"

# The relay is upstream's, unchanged. Queuing streams past the Worker's outbound
# socket cap looked like a fix, but long-lived keep-alive streams then held every
# slot and the feed's images hung forever with no error; upstream's fail-fast is
# the better behaviour for a page that opens dozens of streams at once.

log "installing dependencies"
if [[ -f bun.lock || -f bun.lockb ]]; then
	bun install --frozen-lockfile --silent
else
	bun install --silent
fi

log "building static assets"
bun scripts/build.mjs

# Epoxy loads its WebSocket engine from a file next to main.js. Without it the page
# gets a 404 and every WebSocket throws; the sign-in page uses the same file.
log "shipping the WebSocket engine file"
cp node_modules/@mercuryworkshop/epoxy-tls/full/epoxy.wasm public/proxy/epoxy.wasm
test -s public/proxy/epoxy.wasm || die "the Epoxy wasm did not get copied"
# A page load from before this build cached a 404 for the old path. A content tag
# makes the fetch a new URL, so the browser asks for the file again.
WASM_TAG=$(sha256sum public/proxy/epoxy.wasm | cut -c1-12)
sed -i "s|new URL(\"epoxy.wasm\",import.meta.url)|new URL(\"epoxy.wasm?v=${WASM_TAG}\",import.meta.url)|g" public/proxy/main.js
grep -q "epoxy.wasm?v=" public/proxy/main.js || die "the Epoxy wasm URL has no version tag"

# A worker's importScripts of a data: URL does not pass through the service worker.
# Scramjet rewrote it to a path on this origin, which 404s or is too long for the edge;
# the worker never started. Keep data: and blob: native instead.
log "keeping data: worker scripts native"
bun "${SELF_DIR}/patch-scramjet.mjs" "public/proxy/scramjet/scramjet.js"
grep -qF 'try{let n=(0,g.Qf)(e);if(/^(data|blob):/i.test(n))return n;return(0,A.Oy)(e,this.context,this.meta,t)}catch{return e}' public/proxy/scramjet/scramjet.js \
	|| die "the Scramjet rewrite guard did not apply — scramjet.js changed upstream?"
grep -qF '/*blox-srcdoc*/' public/proxy/scramjet/scramjet.js \
	|| die "the srcdoc guard did not apply — scramjet.js changed upstream?"

log "bundling the worker"
mkdir -p dist
./node_modules/.bin/esbuild src/worker.ts \
	--bundle --format=esm --platform=neutral --target=es2022 \
	--external:cloudflare:sockets --outfile=dist/worker.js

log "staging into ${SITE_DIR}"
rm -rf "${SITE_DIR}/public" "${SITE_DIR}/worker"
mkdir -p "${SITE_DIR}/worker"
cp -r public "${SITE_DIR}/public"
# The module's name carries its content hash. A deploy that changes only worker code has
# an otherwise identical manifest, and a module name the deployer has already seen is not
# uploaded again — which is how a new engine route once went live as the old one.
WORKER_FILE="worker-$(sha256sum dist/worker.js | cut -c1-12).js"
cp dist/worker.js "${SITE_DIR}/worker/${WORKER_FILE}"

log "adding noindex"
bash "${SELF_DIR}/postbuild.sh" "${SITE_DIR}/public"

cat > "${SITE_DIR}/deploy.json" <<JSON
{
  "entrypoint": "${WORKER_FILE}",
  "compatibilityDate": "${COMPAT_DATE}",
  "modules": [{ "name": "${WORKER_FILE}", "type": "esm", "path": "./worker/${WORKER_FILE}" }],
  "assetsDirectory": "./public"
}
JSON

# The same build also deploys straight to Cloudflare Workers. The module name carries
# its content hash, so this file is rewritten on every build; a stale name would deploy
# the previous worker. Four environments give four addresses with the same code.
cat > "${SITE_DIR}/wrangler.jsonc" <<JSON
{
  "name": "weblox-1",
  "main": "./worker/${WORKER_FILE}",
  "compatibility_date": "${COMPAT_DATE}",
  "assets": { "directory": "./public", "binding": "ASSETS" },
  "workers_dev": true,
  "env": {
    "weblox2": {
      "name": "weblox-2",
      "main": "./worker/${WORKER_FILE}",
      "assets": { "directory": "./public", "binding": "ASSETS" }
    },
    "weblox3": {
      "name": "weblox-3",
      "main": "./worker/${WORKER_FILE}",
      "assets": { "directory": "./public", "binding": "ASSETS" }
    },
    "weblox4": {
      "name": "weblox-4",
      "main": "./worker/${WORKER_FILE}",
      "assets": { "directory": "./public", "binding": "ASSETS" }
    }
  }
}
JSON

printf '%s\n' "${FORK_COMMIT}" > "${SITE_DIR}/fork-commit.txt"
log "done — deploy deploy-artifacts/weblox/deploy.json (Sites) or wrangler.jsonc (Cloudflare Workers)"
