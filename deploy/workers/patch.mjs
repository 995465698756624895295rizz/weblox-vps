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

// Which edits have already run on this tree. A marker alone cannot answer that: later edits
// insert into what earlier ones produced, and one edit's marker was once a fragment of
// another's replacement, so the edit read as applied and was silently skipped. The ledger is
// keyed by file and marker and removed by build.sh whenever the tree is reset.
const stateFile = `${work}/.patch-applied.json`;
let state = {};
try {
  state = JSON.parse(readFileSync(stateFile, "utf8"));
} catch {}

// The relay's protocol lives in this repo (wisp-core.ts) and is copied into the
// fork with its Workers adapter, so the build and deploy/local/run.mjs drive one
// implementation instead of two hand-kept copies.
for (const [source, target] of [
  ["wisp-core.ts", "src/wisp-core.ts"],
  ["wisp-adapter.ts", "src/wisp.ts"],
]) {
  copyFileSync(fileURLToPath(new URL(`./${source}`, import.meta.url)), `${work}/${target}`);
}

// A Windows checkout turns the tree's line endings into CRLF; the anchors below are written
// with LF. Accept either, so the same script works from a fresh clone on any OS.
const crlf = (text) => text.replace(/\r?\n/g, "\r\n");

function edit(rel, find, replace, marker) {
  const file = `${work}/${rel}`;
  const key = `${rel}::${marker}`;
  if (state[key]) return; // already applied by an earlier run
  const src = readFileSync(file, "utf8");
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
  state[key] = true;
  writeFileSync(stateFile, JSON.stringify(state));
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

// A rejoin used to download the engine again. Forwarding the client's validator upstream
// came back as a 200 with the whole file — 104 MB for WebClient.wasm — instead of a 304.
// The upstream URL carries the client version, so one version's copy of a file never
// changes and this route can answer the check itself.
edit(
  "src/engine.ts",
  "let cachedVersion: { upload: string; at: number } | null = null;",
  `// The browser's check, answered without the body: the upstream response to it is a 200
// with the whole file (104 MB for WebClient.wasm), not a 304.
function notModified(request: Request, tag: string): Response | null {
  const sent = request.headers.get("if-none-match");
  if (!sent || !sent.split(",").some((entry) => entry.trim() === tag)) return null;
  return new Response(null, {
    status: 304,
    headers: isolated({ "cache-control": "no-cache", etag: tag }),
  });
}

// FNV-1a: enough to tell two settings snapshots apart, and no crypto call to await.
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

let cachedVersion: { upload: string; at: number } | null = null;`,
  "function notModified(",
);

edit(
  "src/engine.ts",
  `    const upload = await engineVersion(env);
    const upstreamUrl = \`\${CDN}/\${upload}-RobloxWebClient/\${encodeURI(relative)}\`;
    const headers = new Headers();
    for (const h of ["if-none-match", "if-modified-since"]) {
      const v = request.headers.get(h);
      if (v) headers.set(h, v);
    }
    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      cf: { cacheTtl: 86400, cacheEverything: true },
    });`,
  `    const upload = await engineVersion(env);
    // The version is in the upstream URL, so one version's copy of a file never changes and
    // a tag built from it can be answered here.
    const tag = \`"\${upload}-\${relative}"\`;
    const unchanged = notModified(request, tag);
    if (unchanged) return unchanged;
    const upstreamUrl = \`\${CDN}/\${upload}-RobloxWebClient/\${encodeURI(relative)}\`;
    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      cf: { cacheTtl: 86400, cacheEverything: true },
    });`,
  "const unchanged = notModified(request, tag);",
);

edit(
  "src/engine.ts",
  `      "cache-control": "no-cache",
    };
    for (const h of ["etag", "last-modified"]) {
      const v = upstream.headers.get(h);
      if (v) out[h] = v;
    }`,
  `      // Not the upstream ETag: the browser checks against the tag above, which this route
      // answers without asking upstream for the body.
      "cache-control": "no-cache",
      etag: tag,
    };`,
  `"cache-control": "no-cache",
      etag: tag,`,
);

// Pinned flags are fetched on every engine start; a body that has not changed gets the same
// treatment. The tag is the snapshot, not the version, so a flag Roblox flips mid-version
// still arrives.
edit(
  "src/engine.ts",
  '    if (relative === "PinnedFlags.json") return await pinnedFlags(env);',
  '    if (relative === "PinnedFlags.json") return await pinnedFlags(request, env);',
  "pinnedFlags(request, env)",
);

edit(
  "src/engine.ts",
  `async function pinnedFlags(env: EngineEnv): Promise<Response> {
  const upload = await engineVersion(env);
  const res = await fetch(FLAGS_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) throw new Error(\`flags: HTTP \${res.status}\`);
  const flags = (await res.json()) as { applicationSettings?: Record<string, unknown> };
  if (!flags.applicationSettings) throw new Error("flags response has no applicationSettings");
  return new Response(
    JSON.stringify({
      engine: upload,
      pinnedAt: new Date().toISOString(),
      applicationSettings: { ...flags.applicationSettings, [DEFAULT_GRAPHICS_QUALITY_FLAG]: "1" },
    }),
    { headers: isolated({ "content-type": MIME.json!, "cache-control": "no-cache" }) },
  );
}`,
  `async function pinnedFlags(request: Request, env: EngineEnv): Promise<Response> {
  const upload = await engineVersion(env);
  const res = await fetch(FLAGS_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) throw new Error(\`flags: HTTP \${res.status}\`);
  const flags = (await res.json()) as { applicationSettings?: Record<string, unknown> };
  if (!flags.applicationSettings) throw new Error("flags response has no applicationSettings");
  const body = JSON.stringify({
    engine: upload,
    applicationSettings: {
      ...flags.applicationSettings,
      [DEFAULT_GRAPHICS_QUALITY_FLAG]: "1",
    },
  });
  // The tag is the exact body, not the version: these settings change within a client version
  // (kill switches, A/B buckets), so a version tag would freeze them for its whole lifetime.
  // A timestamp used to sit in the body, which made the tag describe bytes it did not match.
  const flagsTag = \`"\${upload}-\${fingerprint(body)}"\`;
  const unchanged = notModified(request, flagsTag);
  if (unchanged) return unchanged;
  return new Response(body, {
    headers: isolated({ "content-type": MIME.json!, "cache-control": "no-cache", etag: flagsTag }),
  });
}`,
  "fingerprint(body)",
);

// A card is about 208 px wide, so 768x432 art was more than twice the pixels it can show:
// 36,984 bytes per image instead of 67,158. The dialog is wide enough to show the
// difference, and the CDN serves both sizes off the same hash, so it swaps the size in the
// URL rather than asking the thumbnail API again.
edit(
  "webblox/host.js",
  '&size=768x432&format=Webp&countPerUniverse=1`,',
  '&size=480x270&format=Webp&countPerUniverse=1`,',
  '&size=480x270&format=Webp',
);

edit(
  "webblox/host.js",
  `    if (game.thumb) {
      const image = document.createElement("img");
      image.alt = "";
      image.src = game.thumb;
      dialogArt.append(image);
    }`,
  `    if (game.thumb) {
      const image = document.createElement("img");
      image.alt = "";
      image.src = game.thumb;
      // Same image, drawn larger: the feed carries 480x270 for a 208 px card, and the CDN
      // serves the 768x432 render of the same hash. If that size is missing, fall back.
      if (game.thumb.includes("/480/270/")) {
        image.src = game.thumb.replace("/480/270/", "/768/432/");
        image.addEventListener("error", () => { image.src = game.thumb; }, { once: true });
      }
      dialogArt.append(image);
    }`,
  'game.thumb.replace("/480/270/", "/768/432/")',
);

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

// There is deliberately no test of the engine's 2 GiB WebAssembly allocation: a
// probe has to make that reservation itself, so it can fail where the engine's own
// allocation would have succeeded. See the README for the measurements.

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

// One sort gave a home page with a single row and a screen of empty space, the least
// Roblox-like thing the launcher did. get-sorts already returns the whole home lineup
// in one response, so render its first three lists instead of only top-trending.
edit(
  "webblox/host.js",
  `async function publicTrendingRow() {
  const params = new URLSearchParams({ sessionId: crypto.randomUUID() });
  const response = await robloxJson(\`https://apis.roblox.com/explore-api/v1/get-sorts?\${params}\`);
  const sort = response.sorts?.find((entry) => entry.sortId === "top-trending");
  const games = (sort?.games ?? [])
    .filter((game) => game?.universeId && game?.rootPlaceId)
    .slice(0, 24);
  if (!games.length) throw new Error("Roblox did not return any trending experiences.");
  const thumbs = await gameThumbs([...new Set(games.map((game) => String(game.universeId)))]);
  return {
    title: sort.sortDisplayName || "Top Trending",
    games: games.map((game) => ({
      placeId: String(game.rootPlaceId),
      universeId: String(game.universeId),
      name: game.name || \`Experience \${game.rootPlaceId}\`,
      creator: game.creatorName || null,
      players: game.playerCount,
      thumb: thumbs.get(String(game.universeId)) ?? null,
    })),
  };
}`,
  `async function publicTrendingRows() {
  const params = new URLSearchParams({ sessionId: crypto.randomUUID() });
  const response = await robloxJson(\`https://apis.roblox.com/explore-api/v1/get-sorts?\${params}\`);
  const seen = new Set();
  const sorts = (response.sorts ?? [])
    .filter((entry) => Array.isArray(entry.games) && entry.games.length)
    .slice(0, 3)
    .map((sort) => {
      const games = [];
      for (const game of sort.games) {
        if (!game?.universeId || !game?.rootPlaceId) continue;
        const id = String(game.universeId);
        if (seen.has(id)) continue;
        seen.add(id);
        games.push(game);
        if (games.length === 24) break;
      }
      return { title: sort.sortDisplayName || "Experiences", games };
    });
  if (!sorts.some((row) => row.games.length)) {
    throw new Error("Roblox did not return any trending experiences.");
  }
  const universeIds = [...new Set(sorts.flatMap((row) => row.games.map((game) => String(game.universeId))))];
  const thumbs = await gameThumbs(universeIds);
  return sorts
    .map((row) => ({
      title: row.title,
      games: row.games.map((game) => ({
        placeId: String(game.rootPlaceId),
        universeId: String(game.universeId),
        name: game.name || \`Experience \${game.rootPlaceId}\`,
        creator: game.creatorName || null,
        players: game.playerCount,
        thumb: thumbs.get(String(game.universeId)) ?? null,
      })),
    }))
    .filter((row) => row.games.length);
}`,
  "async function publicTrendingRows",
);

edit(
  "webblox/host.js",
  "sessionAvailable ? homeRows() : publicTrendingRow().then((row) => ({ continueList: [], rows: [row] })),",
  "sessionAvailable ? homeRows() : publicTrendingRows().then((rows) => ({ continueList: [], rows })),",
  "publicTrendingRows().then((rows)",
);

edit(
  "webblox/host.js",
  "const rows = sessionAvailable ? (await homeRows()).rows : [await publicTrendingRow()];",
  "const rows = sessionAvailable ? (await homeRows()).rows : await publicTrendingRows();",
  "await publicTrendingRows();",
);

const cssFile = `${work}/webblox/host.css`;
let css = readFileSync(cssFile, "utf8");

// The fork swaps in a dark palette when the machine is set to dark mode. This page is
// roblox.com's app surface — search, rail, cards — which is light whatever the OS says
// (the dark roblox.com page is the signed-out marketing one), so the block is removed
// rather than overridden: restating the surfaces by hand left dark chips inside the
// white dialogs it did not name.
// Delete one top-level @media block by matching its braces, so a block upstream adds
// after it is not deleted along with it.
function stripMediaBlock(source, opener) {
  const start = source.indexOf(opener);
  if (start === -1) return source;
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        const end = source[i + 1] === "\n" ? i + 2 : i + 1;
        return source.slice(0, start) + source.slice(end);
      }
    }
  }
  console.error(`[patch] unbalanced braces after ${opener}`);
  process.exit(66);
}

const beforeStrip = css;
css = stripMediaBlock(css, "@media (prefers-color-scheme: dark) {");
if (css !== beforeStrip) {
  writeFileSync(cssFile, css);
  applied++;
}

// A detail request that fails printed the transport's stack trace as if it were the
// game's description. A player should get a sentence; the detail belongs in the console.
edit(
  "webblox/host.js",
  `      }).catch((error) => {
        if (selectedGame === selected && !game.description) {
          dialogDescription.textContent = \`Couldn't load description: \${error?.message || error}\`;
        }
      });`,
  `      }).catch((error) => {
        console.warn("experience detail failed", error);
        if (selectedGame === selected && !game.description) {
          dialogDescription.textContent = "The description could not be loaded here.";
        }
      });`,
  "The description could not be loaded here.",
);

// The rest of the launcher's style is upstream's; this layer carries the palette and
// the Chromebook layout. Appended, so equal-specificity rules win, and guarded so a
// re-run does not stack copies.
const LOOK_MARKER = "/* weblox-vps: roblox look + small screens */";
if (!css.includes(LOOK_MARKER)) {
  const look = readFileSync(fileURLToPath(new URL("./look.css", import.meta.url)), "utf8");
  writeFileSync(cssFile, `${css.trimEnd()}\n\n${LOOK_MARKER}\n${look}`);
  applied++;
}

// The tab cloak and its panic key ship as their own file the page loads first, so it can
// hold the tab title from the start and nothing in the fork has to know it exists beyond
// the one script tag.
copyFileSync(fileURLToPath(new URL("./cloak.js", import.meta.url)), `${work}/webblox/cloak.js`);
applied++;
edit(
  "webblox/index.html",
  '<script type="module" src="host.js"></script>',
  '<script src="cloak.js"></script>\n  <script type="module" src="host.js"></script>',
  'src="cloak.js"',
);

// The resolution controller wraps the loader's own pixel-ratio hook, which only exists once
// the player starts, so it has to be on the page before host.js gets that far.
copyFileSync(fileURLToPath(new URL("./resolution.js", import.meta.url)), `${work}/webblox/resolution.js`);
applied++;
edit(
  "webblox/index.html",
  '<script src="cloak.js"></script>',
  '<script src="cloak.js"></script>\n  <script src="resolution.js"></script>',
  'src="resolution.js"',
);

// The ledger says an edit ran, so its marker has to be in the file. Without this a tree that
// was reset under a surviving ledger applies nothing, exits 0, and ships the old copy.
for (const key of Object.keys(state)) {
  const [rel, marker] = key.split("::");
  const text = readFileSync(`${work}/${rel}`, "utf8");
  if (!text.includes(marker) && !text.includes(crlf(marker))) {
    console.error(`[patch] the ledger says ${rel} is patched but its marker is missing`);
    process.exit(68);
  }
}

console.log(`[patch] applied ${applied} edit(s)`);
