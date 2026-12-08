// Apply this repo's changes to a checked-out copy of the fork.
//
// Every edit is anchored on exact source text: if upstream rewrites the line, the
// build fails instead of silently shipping without the fix. Each edit carries a
// marker that only exists once it has been applied, so re-running is safe.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const work = process.argv[2];
if (!work) {
  console.error("usage: patch.mjs <work-dir>");
  process.exit(64);
}

let applied = 0;

// A Windows checkout turns the tree's line endings into CRLF; the anchors below are written
// with LF. Accept either, so the same script works from a fresh clone on any OS.
const crlf = (text) => text.replace(/\r?\n/g, "\r\n");

function edit(rel, find, replace, marker) {
  const file = `${work}/${rel}`;
  const src = readFileSync(file, "utf8");
  if (src.includes(marker)) return; // already applied
  let from = find;
  let to = replace;
  if (!src.includes(from)) {
    if (!src.includes(crlf(find))) {
      console.error(`[patch] anchor missing in ${rel}:\n${find}`);
      process.exit(65);
    }
    from = crlf(find);
    to = crlf(replace);
  }
  writeFileSync(file, src.replace(from, to));
  applied++;
}

// Cloudflare injects its analytics beacon into the served HTML; the service worker
// relayed it, Wisp refused it, and every page load carried a 502.
edit(
  "webblox/sw.js",
  'const DIRECT_HOSTS = new Set(["cdnjs.cloudflare.com"]);',
  'const DIRECT_HOSTS = new Set(["cdnjs.cloudflare.com", "static.cloudflareinsights.com"]);\n' +
    "// Roblox CDN assets go through the Worker's fetch() (see /cdnfetch): a Worker\n" +
    "// holds only a handful of outbound sockets, so relaying a feed of thumbnails\n" +
    "// failed every image past the first few.\n" +
    "const CDN_HOST = /(^|\\.)rbxcdn\\.com$/i;",
  "static.cloudflareinsights.com",
);

// Route those CDN requests to the Worker instead of the socket relay.
edit(
  "webblox/sw.js",
  "async function crossOrigin(request, clientId) {",
  "async function crossOrigin(request, clientId) {\n" +
    '  if (request.method === "GET" && CDN_HOST.test(new URL(request.url).hostname)) {\n' +
    "    try {\n" +
    "      const hit = await fetch(`/cdnfetch?url=${encodeURIComponent(request.url)}`);\n" +
    "      if (hit.ok) return hit;\n" +
    "    } catch {}\n" +
    "  }",
  "CDN_HOST.test(",
);

copyFileSync(fileURLToPath(new URL("./cdn.ts", import.meta.url)), `${work}/src/cdn.ts`);

// A challenge (a two-step code, a CAPTCHA) cannot be shown here: the prompt's "Sign in
// with Roblox" control is display:none in the client's own markup, and there is no
// proxy browser behind it on this host. Upstream's help sent those accounts to it
// anyway; say where they can actually finish instead of at a button that is not there.
edit(
  "webblox/host.js",
  `const CHALLENGE_HELP = {
  captcha: "Roblox wants a CAPTCHA to finish a password sign-in, and only roblox.com can show it. Use Sign in with Roblox above.",
  captchav2: "Roblox wants a CAPTCHA to finish a password sign-in, and only roblox.com can show it. Use Sign in with Roblox above.",
  twostepverification: "This account has 2-step verification. Use Sign in with Roblox above, which can take the code.",
};`,
  `const CHALLENGE_HELP = {
  captcha: "Roblox wants a CAPTCHA to finish a password sign-in. This mirror has no proxy browser on this host to show it, so the sign-in cannot finish here; use the self-hosted server in the README.",
  captchav2: "Roblox wants a CAPTCHA to finish a password sign-in. This mirror has no proxy browser on this host to show it, so the sign-in cannot finish here; use the self-hosted server in the README.",
  twostepverification: "This account has 2-step verification, and this mirror has no proxy browser on this host to take the code, so the sign-in cannot finish here; use the self-hosted server in the README.",
};`,
  "no proxy browser on this host",
);

edit(
  "webblox/host.js",
  'return CHALLENGE_HELP[type] ?? `Roblox wants a "${type}" check before it accepts a password. Use Sign in with Roblox above.`;',
  'return CHALLENGE_HELP[type] ?? `Roblox wants a "${type}" check before it accepts a password. This mirror has no proxy browser on this host, so it cannot finish; use the self-hosted server in the README.`;',
  "so it cannot finish; use the self-hosted server",
);

edit(
  "src/worker.ts",
  'import { handleWisp } from "./wisp";',
  'import { handleCdn } from "./cdn";\nimport { handleWisp } from "./wisp";',
  "handleCdn",
);

edit(
  "src/worker.ts",
  'if (url.pathname.startsWith("/wisp/")) return handleWisp(request);',
  'if (url.pathname === "/cdnfetch") return handleCdn(request);\n    if (url.pathname.startsWith("/wisp/")) return handleWisp(request);',
  "/cdnfetch",
);

console.log(`[patch] applied ${applied} edit(s)`);
