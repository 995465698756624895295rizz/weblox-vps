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
grep -q 'CHALLENGE_CAPTCHA' webblox/host.js \
	|| die "the sign-in copy did not apply — host.js changed upstream?"
grep -q 'The description could not be loaded here.' webblox/host.js \
	|| die "the description fallback did not apply — host.js changed upstream?"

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
  "compatibilityDate": "2025-09-01",
  "modules": [{ "name": "${WORKER_FILE}", "type": "esm", "path": "./worker/${WORKER_FILE}" }],
  "assetsDirectory": "./public"
}
JSON

printf '%s\n' "${FORK_COMMIT}" > "${SITE_DIR}/fork-commit.txt"
log "done — deploy the manifest at deploy-artifacts/weblox/deploy.json"
