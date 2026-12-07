#!/usr/bin/env bash
# Update the upstream checkout and restart the service.
#
#   sudo ./deploy/update.sh              # track origin/main
#   sudo ./deploy/update.sh <commit-sha> # pin a specific commit
set -euo pipefail

TARGET_REF="${1:-main}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

require_root
[[ -d "${WEBLOX_DIR}/.git" ]] || die "no checkout at ${WEBLOX_DIR} — run deploy/install.sh first"
[[ -x "${BUN}" ]] || die "bun not found at ${BUN}"

log "fetching origin"
git -C "${WEBLOX_DIR}" fetch --quiet origin

if git -C "${WEBLOX_DIR}" rev-parse --verify --quiet "${TARGET_REF}^{commit}" >/dev/null; then
	target="${TARGET_REF}"
else
	target="origin/${TARGET_REF}"
	git -C "${WEBLOX_DIR}" rev-parse --verify --quiet "${target}^{commit}" >/dev/null \
		|| die "unknown ref: ${TARGET_REF}"
fi

log "checking out ${target}"
git -C "${WEBLOX_DIR}" checkout --quiet --detach "${target}"
chown -R "${WEBLOX_USER}:${WEBLOX_USER}" "${WEBLOX_DIR}"
log "now at $(git -C "${WEBLOX_DIR}" rev-parse --short HEAD)"

log "installing dependencies"
install_deps

# The client upload id changes between releases; a stale WebClient.js will not
# boot against a new WebClient.wasm, so the engine is always refreshed.
log "refreshing the engine"
fetch_engine || die "engine fetch failed — see Troubleshooting in README.md"

log "restarting weblox.service"
if ! systemctl restart weblox; then
	die "weblox.service failed to start — journalctl -u weblox -n 60 --no-pager"
fi

wait_healthy "$(configured_port)" "$(configured_host)" \
	|| die "service did not come back up — journalctl -u weblox -n 60 --no-pager"
