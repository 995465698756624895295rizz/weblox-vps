#!/usr/bin/env bash
# Bootstrap Webblox on a fresh Debian/Ubuntu VPS. Idempotent: re-running
# updates the checkout, refreshes the engine and restarts the service.
#
#   sudo ./deploy/install.sh
#
# Overrides: WEBLOX_REF  WEBLOX_PORT  WEBLOX_HOST  WEBLOX_DIR  WEBLOX_USER
set -euo pipefail

WEBLOX_REPO="${WEBLOX_REPO:-https://github.com/puiaiu/weblox.git}"
# Pinned upstream commit (puiaiu/weblox main as of 2026-11-26).
WEBLOX_REF="${WEBLOX_REF:-cf9f4549e4ad1d49db0102fb4cbcd132d1569394}"
WEBLOX_HOST="${WEBLOX_HOST:-127.0.0.1}"
WEBLOX_PORT="${WEBLOX_PORT:-8082}"
SERVICE_FILE="/etc/systemd/system/weblox.service"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

require_root
command -v apt-get   >/dev/null 2>&1 || die "this script targets Debian/Ubuntu (apt-get not found)"
command -v systemctl >/dev/null 2>&1 || die "systemd is required"
[[ -f "${SCRIPT_DIR}/weblox.service" ]] || die "weblox.service is missing next to this script"
[[ -f "${REPO_ROOT}/.env.example" ]]   || die ".env.example is missing from the repository root"

mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
if [[ "${mem_kb:-0}" -gt 0 && "${mem_kb}" -lt 7000000 ]]; then
	warn "only $((mem_kb / 1024)) MB RAM detected; 8 GB is recommended and the engine may be OOM-killed"
fi

log "installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# nodejs is deliberately absent: the app runs on Bun, and Bun provides the `node`
# shim the engine-fetch script needs. A distro node would only add an old runtime.
apt-get install -y -qq --no-install-recommends ca-certificates curl git unzip

if [[ ! -x "${BUN}" ]]; then
	log "installing bun into ${BUN_INSTALL_DIR}"
	mkdir -p "${BUN_INSTALL_DIR}"
	curl -fsSL https://bun.sh/install | BUN_INSTALL="${BUN_INSTALL_DIR}" bash >/dev/null
	chmod -R a+rX "${BUN_INSTALL_DIR}"
fi
[[ -x "${BUN}" ]] || die "bun installation failed (expected ${BUN})"

bun_version="$("${BUN}" --version)"
bun_major="${bun_version%%.*}"
bun_rest="${bun_version#*.}"
bun_minor="${bun_rest%%.*}"
log "bun ${bun_version}"
if [[ "${bun_major}" -lt 1 ]] || { [[ "${bun_major}" -eq 1 ]] && [[ "${bun_minor}" -lt 3 ]]; }; then
	die "bun >= 1.3 is required (upstream pins @types/bun ^1.3); found ${bun_version}"
fi

if ! id -u "${WEBLOX_USER}" >/dev/null 2>&1; then
	log "creating system user ${WEBLOX_USER}"
	useradd --system --user-group --create-home --home-dir /var/lib/weblox --shell /usr/sbin/nologin "${WEBLOX_USER}"
fi
install -d -o "${WEBLOX_USER}" -g "${WEBLOX_USER}" -m 0750 /var/lib/weblox

if [[ -d "${WEBLOX_DIR}/.git" ]]; then
	log "reusing the checkout at ${WEBLOX_DIR}"
	git -C "${WEBLOX_DIR}" fetch --quiet origin || warn "fetch failed; keeping the local copy"
else
	log "cloning upstream weblox"
	mkdir -p "$(dirname -- "${WEBLOX_DIR}")"
	git clone --quiet "${WEBLOX_REPO}" "${WEBLOX_DIR}"
fi

if ! git -C "${WEBLOX_DIR}" cat-file -e "${WEBLOX_REF}^{commit}" 2>/dev/null; then
	git -C "${WEBLOX_DIR}" fetch --quiet origin main || die "cannot fetch ${WEBLOX_REF}"
fi
git -C "${WEBLOX_DIR}" checkout --quiet --detach "${WEBLOX_REF}" \
	|| die "cannot check out ${WEBLOX_REF}"
chown -R "${WEBLOX_USER}:${WEBLOX_USER}" "${WEBLOX_DIR}"
log "upstream at $(git -C "${WEBLOX_DIR}" rev-parse --short HEAD)"

log "installing dependencies"
install_deps

log "fetching the Roblox WebClient engine (~100 MB; a few minutes)"
fetch_engine || die "engine fetch failed — see Troubleshooting in README.md"

log "writing ${ENV_FILE}"
install -d -m 0755 "$(dirname -- "${ENV_FILE}")"
if [[ -f "${ENV_FILE}" ]]; then
	log "keeping the existing environment file"
else
	install -m 0640 "${REPO_ROOT}/.env.example" "${ENV_FILE}"
	sed -i -E "s|^HOST=.*|HOST=${WEBLOX_HOST}|; s|^PORT=.*|PORT=${WEBLOX_PORT}|" "${ENV_FILE}"
fi
chown root:"${WEBLOX_USER}" "${ENV_FILE}"
chmod 0640 "${ENV_FILE}"

# The service reads this file, so it — not our own default — decides the port.
effective_port="$(configured_port)"

log "installing and starting weblox.service"
install -m 0644 "${SCRIPT_DIR}/weblox.service" "${SERVICE_FILE}"
systemctl daemon-reload
systemctl enable weblox >/dev/null 2>&1 || true
systemctl restart weblox

log "waiting for the service to answer"
wait_healthy "${effective_port}" \
	|| die "no response on 127.0.0.1:${effective_port} — inspect: journalctl -u weblox -n 60 --no-pager"

cat <<EOF

[weblox] running on 127.0.0.1:${effective_port}

Next: expose it at your domain with one of the two options in README.md

  A) Cloudflare Tunnel (no open ports)
       sudo ./deploy/tunnel-setup.sh blox.example.com

  B) Caddy with a public IP
       sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
       sudo \${EDITOR} /etc/caddy/Caddyfile
       sudo systemctl reload caddy

Weblox has no login of its own. Put Cloudflare Access, a private network, or
basic auth in front of it before you share the URL. Keep it single-user.

EOF
