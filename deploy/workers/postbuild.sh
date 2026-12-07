#!/usr/bin/env bash
# Additions that are not part of the upstream fork:
#   - robots.txt + X-Robots-Tag, so a Roblox-login lookalike on this domain is not indexed
#   - a dismissible notice, plus the inert "Sign in" control disabled, because on this host
#     the login scripts fail through the relay: the button has no handler and does nothing,
#     which reads as a broken site rather than a mirror that cannot authenticate.
# Idempotent: re-running replaces the block instead of stacking it.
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

index="${PUBLIC_DIR}/blox/index.html"
if [[ -f "${index}" ]]; then
	frag="$(mktemp)"
	cat > "${frag}" <<'HTML'
  <script>
  /* weblox-mirror */
  (() => {
    const bar = document.createElement("div");
    bar.id = "weblox-notice";
    bar.setAttribute("role", "note");
    bar.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111827;color:#f9fafb;font:13px/1.45 system-ui,-apple-system,sans-serif;padding:10px 42px 10px 14px;text-align:center;border-top:1px solid #374151";
    bar.append("This mirror cannot sign in: Roblox\u2019s sign-in scripts never load through the relay on this host, so the form stays empty. Browsing works \u2014 playing needs the self-hosted server.");
    const close = document.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "Dismiss");
    close.textContent = "\u00d7";
    close.style.cssText = "position:absolute;top:2px;right:8px;background:none;border:0;color:#9ca3af;font-size:18px;line-height:1;cursor:pointer;padding:4px";
    close.addEventListener("click", () => bar.remove());
    bar.appendChild(close);
    document.body.appendChild(bar);
    const flag = (doc) => {
      try {
        for (const el of doc.querySelectorAll("button,a,[role=button]")) {
          if ((el.textContent || "").trim() !== "Sign in" || el.dataset.webloxDead) continue;
          el.dataset.webloxDead = "1";
          el.setAttribute("aria-disabled", "true");
          el.title = "Sign-in does not work on this mirror";
          el.style.opacity = "0.45";
          el.style.cursor = "not-allowed";
          el.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (bar.isConnected && bar.animate) bar.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 300 });
          }, true);
        }
      } catch {}
    };
    const sweep = () => {
      flag(document);
      for (const f of document.querySelectorAll("iframe")) {
        try { if (f.contentDocument) flag(f.contentDocument); } catch {}
      }
    };
    sweep();
    const timer = setInterval(sweep, 800);
    setTimeout(() => clearInterval(timer), 30000);
  })();
  </script>
HTML
	# Drop any earlier injection, then place the current one before </body>.
	grep -v 'weblox-notice\|weblox-mirror' "${index}" > "${index}.clean" || true
	awk -v fragfile="${frag}" '/<\/body>/ { while ((getline line < fragfile) > 0) print line; close(fragfile) } { print }' \
		"${index}.clean" > "${index}.new"
	mv "${index}.new" "${index}"
	rm -f "${index}.clean" "${frag}"
fi
