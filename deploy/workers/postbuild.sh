#!/usr/bin/env bash
# Additions that are not part of the upstream fork:
#   - robots.txt + X-Robots-Tag, so a Roblox-login lookalike on this domain is not indexed
#
# Nothing is injected into the page. An earlier version added a "this mirror cannot sign in"
# notice and disabled every "Sign in" button: that was wrong — the username/password prompt
# posts to auth.roblox.com through the relay and Roblox answers — and its capture-phase click
# handler swallowed the form's submit, so the one control that mattered did nothing.
# Usage: postbuild.sh <public-dir>
set -euo pipefail

PUBLIC_DIR="${1:-}"
if [[ -z "${PUBLIC_DIR}" || ! -d "${PUBLIC_DIR}" ]]; then
	echo "usage: $0 <public-dir>" >&2
	exit 64
fi

printf 'User-agent: *\nDisallow: /\n' > "${PUBLIC_DIR}/robots.txt"

headers="${PUBLIC_DIR}/_headers"
if [[ -f "${headers}" ]] && ! grep -q 'X-Robots-Tag' "${headers}"; then
	printf '\n/*\n  X-Robots-Tag: noindex\n' >> "${headers}"
fi
