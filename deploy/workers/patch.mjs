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

// A two-step code or a CAPTCHA cannot be shown on this host: the prompt's "Sign in with
// Roblox" control is display:none in the client's own markup, and there is no proxy
// browser behind it. Upstream sent those accounts to that control, and the prompt
// advertised a proxy browser the page does not have, so both are rewritten here.
const PASTE_COOKIE = "Paste a .ROBLOSECURITY cookie from roblox.com below";

edit(
  "webblox/host.js",
  `const CHALLENGE_HELP = {
  captcha: "Roblox wants a CAPTCHA to finish a password sign-in, and only roblox.com can show it. Use Sign in with Roblox above.",
  captchav2: "Roblox wants a CAPTCHA to finish a password sign-in, and only roblox.com can show it. Use Sign in with Roblox above.",
  twostepverification: "This account has 2-step verification. Use Sign in with Roblox above, which can take the code.",
};`,
  `const CHALLENGE_CAPTCHA =
  "Roblox wants a CAPTCHA to finish this sign-in, and this mirror cannot show one. ${PASTE_COOKIE}, or use the self-hosted server.";
const CHALLENGE_TWO_STEP =
  "This account has 2-step verification, and this mirror cannot show the code prompt. ${PASTE_COOKIE}, or use the self-hosted server.";
const CHALLENGE_HELP = {
  captcha: CHALLENGE_CAPTCHA,
  captchav2: CHALLENGE_CAPTCHA,
  twostepverification: CHALLENGE_TWO_STEP,
};`,
  "const CHALLENGE_CAPTCHA =",
);

edit(
  "webblox/host.js",
  'return CHALLENGE_HELP[type] ?? `Roblox wants a "${type}" check before it accepts a password. Use Sign in with Roblox above.`;',
  'return CHALLENGE_HELP[type] ?? "Roblox wants an extra check this mirror cannot show, so the sign-in cannot finish here; use the self-hosted server instead.";',
  "Roblox wants an extra check this mirror cannot show",
);

// The engine asks for a 2 GiB shared WebAssembly memory before it renders a
// frame. Desktop Chrome grants it; some embedded Chromium builds cap a single
// memory at 1 GiB, and the engine's own failure is an unhelpful "Unable to start
// Roblox". Name the browser problem before anyone is asked to sign in for a game
// this browser can never start.
edit(
  "webblox/host.js",
  `  say("Checking your Roblox session…");`,
  `  // The same allocation the engine makes next; a build that refuses it cannot
  // render a frame, and the engine only says so as a blank "Unable to start".
  // 32768 is the engine's default at the pinned build; the engine reads the live
  // FIntWasmMemoryPages flag, so a change there would move the real requirement.
  try {
    new WebAssembly.Memory({ initial: 32768, maximum: 32768, shared: true });
  } catch {
    throw new Error(
      "This browser cannot give Roblox the 2 GiB of WebAssembly memory its client needs, so the game cannot start here. Open this mirror in Chrome or Edge.",
    );
  }
  say("Checking your Roblox session…");`,
  "2 GiB of WebAssembly memory",
);

// The prompt offered a proxy browser the page does not have, and a proxy sign-in that
// this host cannot serve. Say what the form actually does.
edit(
  "webblox/host.js",
  `<p>Sign in with your Roblox username and password, or in this site's proxy browser. Either way the session ends up here, so there is no cookie to copy.</p>`,
  `<p>Sign in with your Roblox username and password; the session stays in this browser, so the password path has no cookie to copy.</p>`,
  "so the password path has no cookie to copy.",
);

edit(
  "webblox/host.js",
  `<p>Roblox asks some sign-ins for a CAPTCHA or a two-step code; only the proxy browser can show those.</p>`,
  `<p>If Roblox asks for a CAPTCHA or a two-step code, this mirror cannot show it; paste a <code>.ROBLOSECURITY</code> cookie from roblox.com below instead.</p>`,
  "paste a <code>.ROBLOSECURITY</code> cookie from roblox.com below instead.",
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
