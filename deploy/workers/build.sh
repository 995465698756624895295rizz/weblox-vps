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
log "fork at $(git -C "${WORK_DIR}" rev-parse --short HEAD)"

cd "${WORK_DIR}"

# Cloudflare injects its analytics beacon into served HTML. The service worker
# relays every cross-origin request and Wisp refuses that host, so without this
# every page load produced a 502. Let it load directly, as cdnjs already does.
if ! grep -q 'static.cloudflareinsights.com' webblox/sw.js; then
	log "patching DIRECT_HOSTS for the analytics beacon"
	sed 's|const DIRECT_HOSTS = new Set(\["cdnjs.cloudflare.com"\]);|const DIRECT_HOSTS = new Set(["cdnjs.cloudflare.com", "static.cloudflareinsights.com"]);|' \
		webblox/sw.js > webblox/sw.js.tmp
	mv webblox/sw.js.tmp webblox/sw.js
fi
# The sed silently no-ops if upstream rewrites that line, which would quietly
# restore the 502 on every page load. Fail instead.
grep -q 'static.cloudflareinsights.com' webblox/sw.js \
	|| die "DIRECT_HOSTS patch did not apply — app.js/sw.js changed upstream?"

# The relay opens one connect() per stream, but a Worker may hold only a handful
# of outbound sockets, so roblox.com/login's ~120 scripts failed with handshake
# EOF and the login form never mounted. This replaces the relay with a version
# that queues streams over the cap. See deploy/workers/patches/wisp.ts.
# The patch is a whole-file copy, so fail if upstream's file is not the one the
# patch was derived from — otherwise its changes would be silently thrown away.
EXPECTED_WISP_SHA=611f2c4196c8097c51ac428de951224d25ff25be6db1fb60f71320af84c3fd30
wisp_sha="$(git -C "${WORK_DIR}" show "${FORK_COMMIT}:src/wisp.ts" | sha256sum | cut -d' ' -f1)"
if [[ "${wisp_sha}" != "${EXPECTED_WISP_SHA}" ]]; then
	die "src/wisp.ts is not the version the relay patch was derived from — re-derive deploy/workers/patches/wisp.ts"
fi
log "patching the Wisp relay for the per-invocation socket cap"
cp "${SELF_DIR}/patches/wisp.ts" src/wisp.ts
grep -q 'const MAX_LIVE = 5;' src/wisp.ts \
	|| die "wisp patch did not land — src/wisp.ts changed upstream?"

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
rm -rf "${SITE_DIR}/public"
mkdir -p "${SITE_DIR}/worker"
cp -r public "${SITE_DIR}/public"
cp dist/worker.js "${SITE_DIR}/worker/worker.js"

log "adding noindex and the sign-in notice"
bash "${SELF_DIR}/postbuild.sh" "${SITE_DIR}/public"

cat > "${SITE_DIR}/deploy.json" <<'JSON'
{
  "entrypoint": "worker.js",
  "compatibilityDate": "2025-09-01",
  "modules": [{ "name": "worker.js", "type": "esm", "path": "./worker/worker.js" }],
  "assetsDirectory": "./public"
}
JSON

printf '%s\n' "${FORK_COMMIT}" > "${SITE_DIR}/fork-commit.txt"
log "done — deploy the manifest at deploy-artifacts/weblox/deploy.json"
