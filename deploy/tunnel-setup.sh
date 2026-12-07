#!/usr/bin/env bash
# Wire a Cloudflare Tunnel to the local weblox service.
#
#   sudo ./deploy/tunnel-setup.sh blox.example.com
#   sudo FORCE=1 ./deploy/tunnel-setup.sh blox.example.com   # overwrite a config
#                                                            # this script did not write
#
# Prerequisites, both done once by hand:
#   1. cloudflared is installed
#   2. cloudflared tunnel login
set -euo pipefail

DOMAIN="${1:-}"
TUNNEL_NAME="${TUNNEL_NAME:-weblox}"
CFG_DIR="/etc/cloudflared"
CFG="${CFG_DIR}/config.yml"
MARKER="# managed by weblox-vps (deploy/tunnel-setup.sh)"
UNIT_FILE="/etc/systemd/system/cloudflared.service"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

require_root
[[ -n "${DOMAIN}" ]] || die "usage: sudo $0 <hostname>   e.g. sudo $0 blox.example.com"
command -v cloudflared >/dev/null 2>&1 \
	|| die "cloudflared is not installed — see README.md, Option A"

template="${SCRIPT_DIR}/cloudflared/config.yml.example"
[[ -f "${template}" ]] || die "missing template: ${template}"

cloudflared tunnel list >/dev/null 2>&1 \
	|| die "cloudflared is not authenticated — run 'cloudflared tunnel login' first"

tunnel_uuid_of() {
	cloudflared tunnel list 2>/dev/null \
		| awk -v name="${TUNNEL_NAME}" '$2 == name {print $1; exit}'
}

port="$(configured_port)"
host="$(configured_host)"
if [[ ! -f "${ENV_FILE}" ]]; then
	warn "${ENV_FILE} is missing; assuming ${host}:${port} (run deploy/install.sh first)"
fi
if ! curl -fsS -o /dev/null --max-time 3 "http://${host}:${port}/blox/"; then
	warn "weblox is not answering on ${host}:${port}; start it with: systemctl start weblox"
fi

install -d -m 0700 "${CFG_DIR}"

tunnel_uuid="$(tunnel_uuid_of)"
if [[ -z "${tunnel_uuid}" ]]; then
	log "creating tunnel ${TUNNEL_NAME}"
	cloudflared tunnel create "${TUNNEL_NAME}" >/dev/null 2>&1 || true
	tunnel_uuid="$(tunnel_uuid_of)"
fi
[[ -n "${tunnel_uuid}" ]] \
	|| die "could not create or find tunnel ${TUNNEL_NAME} — run 'cloudflared tunnel create ${TUNNEL_NAME}' and re-run"
log "using tunnel ${TUNNEL_NAME} (${tunnel_uuid})"

creds_src=""
for candidate in "${HOME}/.cloudflared/${tunnel_uuid}.json" "/root/.cloudflared/${tunnel_uuid}.json"; do
	if [[ -f "${candidate}" ]]; then
		creds_src="${candidate}"
		break
	fi
done
[[ -n "${creds_src}" ]] \
	|| die "no credentials file for ${tunnel_uuid}; expected ${HOME}/.cloudflared/${tunnel_uuid}.json"

install -m 0600 "${creds_src}" "${CFG_DIR}/${tunnel_uuid}.json"
log "installed credentials to ${CFG_DIR}/${tunnel_uuid}.json"

# An existing config may route other hostnames on this box. Overwriting it would
# silently take them offline, so only replace a file this script wrote, and only
# without FORCE=1 when that file already routes this same hostname.
if [[ -f "${CFG}" ]]; then
	if ! grep -qF "${MARKER}" "${CFG}"; then
		[[ "${FORCE:-0}" == "1" ]] || die "refusing to overwrite ${CFG}: it was not written by this script and may route other services.
Add this entry to its ingress list yourself, or re-run with FORCE=1 to replace it:
  - hostname: ${DOMAIN}
    service: http://${host}:${port}"
		warn "FORCE=1: replacing a config this script did not write"
	elif ! grep -qF "hostname: ${DOMAIN}" "${CFG}"; then
		[[ "${FORCE:-0}" == "1" ]] || die "${CFG} was written for a different hostname; replacing it would take that route offline.
Re-run with FORCE=1 to replace it, or merge this entry into its ingress list by hand:
  - hostname: ${DOMAIN}
    service: http://${host}:${port}"
		warn "FORCE=1: replacing the previous hostname in ${CFG}"
	fi
fi

backup=""
if [[ -f "${CFG}" ]]; then
	backup="${CFG}.bak.$(date +%Y%m%d%H%M%S)"
	cp -p "${CFG}" "${backup}"
	log "backed up the previous config to ${backup}"
fi

{
	printf '%s\n' "${MARKER}"
	sed -e "s|<TUNNEL_UUID>|${tunnel_uuid}|g" \
		-e "s|blox.example.com|${DOMAIN}|g" \
		-e "s|http://127.0.0.1:8082|$(sed_repl "http://${host}:${port}")|g" \
		"${template}"
} > "${CFG}"
chmod 0640 "${CFG}"
log "wrote ${CFG} for ${DOMAIN} -> ${host}:${port}"

log "routing ${DOMAIN} to tunnel ${TUNNEL_NAME}"
cloudflared tunnel route dns "${TUNNEL_NAME}" "${DOMAIN}" \
	|| warn "DNS route failed; the record may already exist"

if [[ -f "${UNIT_FILE}" ]]; then
	log "cloudflared.service is already installed"
else
	log "installing the cloudflared service"
	if ! install_out="$(cloudflared service install 2>&1)"; then
		warn "cloudflared service install failed:"
		printf '%s\n' "${install_out}" >&2
		if [[ -n "${backup}" ]]; then
			warn "restore the previous config with: cp '${backup}' '${CFG}'"
		fi
		die "install the service by hand, then re-run this script"
	fi
fi

systemctl enable cloudflared >/dev/null 2>&1 || true
if ! systemctl restart cloudflared; then
	die "could not restart cloudflared — journalctl -u cloudflared -n 60 --no-pager"
fi
sleep 3

if ! systemctl is-active --quiet cloudflared; then
	die "cloudflared did not start — journalctl -u cloudflared -n 60 --no-pager"
fi
log "cloudflared is running"

cat <<EOF

[weblox] https://${DOMAIN}/ should reach weblox within a minute.

The instance has no login of its own. Before sharing it, add Cloudflare
Access (Zero Trust -> Access -> Applications) for ${DOMAIN}, and keep it to
yourself: anyone who loads the page is running code your server serves.
EOF

if [[ -n "${backup}" ]]; then
	cat <<EOF

Previous config kept at: ${backup}
EOF
fi
