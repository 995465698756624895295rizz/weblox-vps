#!/usr/bin/env bash
# Shared helpers for the deploy scripts. Sourced, never executed directly.

WEBLOX_DIR="${WEBLOX_DIR:-/opt/weblox}"
WEBLOX_USER="${WEBLOX_USER:-weblox}"
WEBLOX_HOME="${WEBLOX_HOME:-/var/lib/weblox}"
BUN_INSTALL_DIR="${BUN_INSTALL_DIR:-/opt/bun}"
ENV_FILE="${ENV_FILE:-/etc/weblox/weblox.env}"
BUN="${BUN_INSTALL_DIR}/bin/bun"

log()  { printf '\033[1;34m[weblox]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[weblox]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[weblox]\033[0m %s\n' "$*" >&2; exit 1; }

require_root() {
	[[ ${EUID} -eq 0 ]] || die "run as root: sudo $0"
}

# Listen port from the environment file, falling back to the app default.
configured_port() {
	local port
	port="$(awk -F= '/^PORT=/ {v = $2; sub(/#.*/, "", v); gsub(/[[:space:]]/, "", v); print v; exit}' "${ENV_FILE}" 2>/dev/null || true)"
	printf '%s\n' "${port:-8082}"
}

# Address to probe. A wildcard bind is reachable on loopback, so probe there.
# A bare IPv6 literal has to be bracketed to form a URL; an already-bracketed
# one is passed through so it is not wrapped twice.
configured_host() {
	local host
	host="$(awk -F= '/^HOST=/ {v = $2; sub(/#.*/, "", v); gsub(/[[:space:]]/, "", v); print v; exit}' "${ENV_FILE}" 2>/dev/null || true)"
	case "${host}" in
		"" | "0.0.0.0" | "::" | "[::]") printf '%s\n' "127.0.0.1" ;;
		\[*\]) printf '%s\n' "${host}" ;;
		*:*) printf '[%s]\n' "${host}" ;;
		*) printf '%s\n' "${host}" ;;
	esac
}

# Escape a value for use as a sed replacement with the | delimiter. A bare & in
# the replacement expands to the whole match and a bare | ends the expression.
sed_repl() {
	printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'
}

run_as_weblox() {
	runuser -u "${WEBLOX_USER}" -- \
		env HOME="${WEBLOX_HOME}" BUN_INSTALL="${BUN_INSTALL_DIR}" "$@"
}

install_deps() {
	if [[ -f "${WEBLOX_DIR}/bun.lock" ]] \
		&& run_as_weblox bash -lc "cd '${WEBLOX_DIR}' && '${BUN}' install --frozen-lockfile"; then
		return 0
	fi
	warn "strict install failed; retrying without --frozen-lockfile"
	run_as_weblox bash -lc "cd '${WEBLOX_DIR}' && '${BUN}' install"
}

# package.json shells out to `node`, which we do not install; Bun puts that shim
# on PATH and implements the node: APIs the script uses. If a Bun build ever
# stops providing it, run the fetcher file directly under Bun instead.
fetch_engine() {
	if run_as_weblox bash -lc "cd '${WEBLOX_DIR}' && '${BUN}' run fetch:webblox"; then
		return 0
	fi
	warn "package script failed; running the fetcher under bun instead"
	run_as_weblox bash -lc "cd '${WEBLOX_DIR}' && '${BUN}' scripts/fetch-webblox.mjs"
}

wait_healthy() {
	local port="${1:-8082}" host="${2:-127.0.0.1}" attempt
	for attempt in $(seq 1 40); do
		if curl -fsS -o /dev/null --max-time 3 "http://${host}:${port}/blox/"; then
			log "healthy at http://${host}:${port}/blox/"
			return 0
		fi
		sleep 2
	done
	return 1
}
