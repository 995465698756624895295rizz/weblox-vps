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

# The launcher no longer imports epoxy.mjs (all HTTP uses /proxyfetch), and the
# proxy bundles its own copy, so this 1.7 MB file would ship unused.
rm -f "${PUBLIC_DIR}/blox/epoxy.mjs"

headers="${PUBLIC_DIR}/_headers"
if [[ -f "${headers}" ]] && ! grep -q 'X-Robots-Tag' "${headers}"; then
	printf '\n/*\n  X-Robots-Tag: noindex\n' >> "${headers}"
fi

# The sign-in popup is opened by /blox/, which sends COOP same-origin. Without the
# same policy here the popup lands in another browsing-context group, the opener
# loses the window reference, and it cannot close the window after the cookie is
# adopted. COOP affects only the top-level page, not the proxied frame inside it.
if [[ -f "${headers}" ]] && ! grep -qx '/proxy' "${headers}"; then
	printf '\n/proxy\n/proxy/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: same-origin\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Content-Type-Options: nosniff\n' >> "${headers}"
fi
