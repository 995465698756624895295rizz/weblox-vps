#!/usr/bin/env bash
# Additions that are not part of the upstream fork:
#   - robots.txt + X-Robots-Tag, so a Roblox-login lookalike on this domain is not indexed
#   - a visible notice, because "Sign in" on the proxied page is inert here: the login
#     scripts fail through the relay, so the button has no handler and nothing happens.
# Idempotent. Usage: postbuild.sh <public-dir>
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

index="${PUBLIC_DIR}/blox/index.html"
if [[ -f "${index}" ]] && ! grep -q 'weblox-notice' "${index}"; then
	frag="$(mktemp)"
	cat > "${frag}" <<'HTML'
  <div id="weblox-notice" role="note" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111827;color:#f9fafb;font:13px/1.45 system-ui,-apple-system,sans-serif;padding:10px 14px;text-align:center;border-top:1px solid #374151">This mirror cannot sign in: Roblox&rsquo;s sign-in scripts never load through the relay on this host, so the form stays empty. Browsing works &mdash; playing needs the self-hosted server.</div>
HTML
	awk -v fragfile="${frag}" '/<\/body>/ { while ((getline line < fragfile) > 0) print line; close(fragfile) } { print }' "${index}" > "${index}.new"
	mv "${index}.new" "${index}"
	rm -f "${frag}"
fi
