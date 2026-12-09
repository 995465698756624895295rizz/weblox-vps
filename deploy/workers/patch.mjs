// Apply this repo's changes to a checked-out copy of the fork.
//
// Every edit is anchored on exact source text: if upstream rewrites the line, the
// build fails instead of silently shipping without the fix. Each edit carries a
// marker that must appear in the replacement; the build resets the fork first.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const work = process.argv[2];
if (!work) {
  console.error("usage: patch.mjs <work-dir>");
  process.exit(64);
}

let applied = 0;

// The relay's protocol lives in this repo (wisp-core.ts) and is copied into the
// fork with its Workers adapter, so the build and deploy/local/run.mjs drive one
// implementation instead of two hand-kept copies.
for (const [source, target] of [
  ["wisp-core.ts", "src/wisp-core.ts"],
  ["wisp-adapter.ts", "src/wisp.ts"],
  ["fetchproxy.ts", "src/fetchproxy.ts"],
  ["proxy-asset.ts", "src/proxy-asset.ts"],
  ["captcha-log.ts", "proxy/captcha-log.ts"],
]) {
  copyFileSync(fileURLToPath(new URL(`./${source}`, import.meta.url)), `${work}/${target}`);
}

// A Windows checkout turns the tree's line endings into CRLF; the anchors below are written
// with LF. Accept either, so the same script works from a fresh clone on any OS.
const crlf = (text) => text.replace(/\r?\n/g, "\r\n");

function edit(rel, find, replace, marker) {
  const file = `${work}/${rel}`;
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
  // Every marker is a fragment of the replacement, so it checks the edit's own definition:
  // a marker that does not end up in the file means this pair is wrong, not that the tree is.
  if (!to.includes(marker) && !to.includes(crlf(marker))) {
    console.error(`[patch] the replacement for ${rel} does not contain its marker:\n${replace}`);
    process.exit(67);
  }
  writeFileSync(file, src.replace(from, to));
  applied++;
}

// The GitHub Pages shell loads /blox/ in a frame. The page is cross-origin isolated,
// and its CORP used to be same-origin, so a cross-origin frame could not embed it.
// Keep COOP/COEP, but let the shell embed the page.
edit(
  "scripts/build.mjs",
  "  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: same-origin",
  "  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: cross-origin",
  "Cross-Origin-Resource-Policy: cross-origin",
);

// Cloudflare injects its analytics beacon into the served HTML; the service worker
// relayed it, Wisp refused it, and every page load carried a 502.
edit(
  "webblox/sw.js",
  'const DIRECT_HOSTS = new Set(["cdnjs.cloudflare.com"]);',
  'const DIRECT_HOSTS = new Set(["cdnjs.cloudflare.com", "static.cloudflareinsights.com"]);\n' +
    "// Roblox CDN assets go through the Worker's fetch() (see /cdnfetch): a Worker\n" +
    "// holds only a handful of outbound sockets, so relaying a feed of thumbnails\n" +
    "// failed every image past the first few.\n" +
    "const CDN_HOST = /(^|[.])rbxcdn[.]com$/i;",
  "const CDN_HOST = /",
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
  "CDN_HOST.test",
);

// The launcher sent its HTTP over the Wisp relay, whose raw socket to Roblox dies
// in the TLS handshake (`tls handshake eof`) on a Worker. Its API now uses
// /proxyfetch, one ordinary fetch() per request; the Wisp socket is gone from the
// page, and boot no longer waits for one that never answers.
edit(
  "webblox/host.js",
  'const WISP_KEY = "blox.wisp";',
  "// The launcher's HTTP goes through the Worker's fetch() relay (/proxyfetch).",
  "fetch() relay (/proxyfetch)",
);

edit(
  "webblox/host.js",
  `// ---- Wisp transport ---------------------------------------------------------

// Opened with ?wisp=<server> (the opener may be on another origin, so
// localStorage cannot carry it), the page remembers that server for the joins
// that follow. Otherwise it uses /wisp/ on this host, which server.ts serves.

function wispUrl() {
  const url = new URL(location.href);
  const given = url.searchParams.get("wisp");
  if (given !== null) {
    if (/^wss?:\\/\\//i.test(given)) localStorage.setItem(WISP_KEY, given);
    url.searchParams.delete("wisp");
    history.replaceState(history.state, "", url);
  }
  const stored = localStorage.getItem(WISP_KEY);
  if (stored && /^wss?:\\/\\//i.test(stored)) return stored;
  return \`\${location.protocol === "https:" ? "wss" : "ws"}://\${location.host}/wisp/\`;
}

const WISP = wispUrl();`,
  "// ---- HTTP transport ---------------------------------------------------------",
  "---- HTTP transport",
);

edit(
  "webblox/host.js",
  `// Epoxy waits forever on a Wisp server that never answers; give up instead.
const REQUEST_TIMEOUT_MS = 30_000;

const transport = (async () => {
  const { default: EpoxyTransport } = await import(new URL("epoxy.mjs", ROOT).href);
  const epoxy = new EpoxyTransport({ wisp: WISP });
  await epoxy.init();
  return epoxy;
})();

// ---- Cookie jar ---------------------------------------------------------------`,
  "// ---- Cookie jar ---------------------------------------------------------------",
  "---- Cookie jar",
);

edit(
  "webblox/host.js",
  "async function upstream({ url, method, headers, body }) {",
  `// The Worker's fetch() reaches Roblox; its raw socket to a Roblox host fails
// during the TLS handshake (\`tls handshake eof\`). /proxyfetch is one ordinary
// fetch() per request, and it returns the status and headers inside its own.
function b64(text) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function unb64(text) {
  return new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)));
}

async function relayed(target, method, body, headers) {
  const url = new URL("/proxyfetch", location.origin);
  url.searchParams.set("url", target.href);
  const meta = new Headers();
  meta.set("x-blox-method", method);
  meta.set("x-blox-headers", b64(JSON.stringify(headers)));
  let payload = body;
  if (payload && typeof payload !== "string" && !(payload instanceof Blob) && !(payload instanceof ArrayBuffer)) {
    payload = await new Response(payload).arrayBuffer();
  }
  // A Worker fetch that never answers must not leave the feed or the sign-in
  // waiting forever; the old Wisp path had the same 30-second limit.
  const response = await fetch(url, {
    method: "POST",
    headers: meta,
    body: payload ?? undefined,
    credentials: "omit",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.headers.has("x-blox-status")) {
    let detail = "";
    try {
      detail = (await response.text()).trim();
    } catch {}
    throw new Error(\`\${target.hostname}: \${detail || \`relay answered \${response.status}\`}\`);
  }
  let list = [];
  try {
    const parsed = JSON.parse(unb64(response.headers.get("x-blox-headers") ?? ""));
    if (Array.isArray(parsed)) list = parsed;
  } catch {}
  return {
    status: Number(response.headers.get("x-blox-status")),
    statusText: decodeURIComponent(response.headers.get("x-blox-status-text") ?? ""),
    headers: list,
    body: await response.arrayBuffer(),
  };
}

async function upstream({ url, method, headers, body }) {`,
  "async function relayed(",
);

edit(
  "webblox/host.js",
  `  const epoxy = await transport;
  let timer;
  const response = await Promise.race([
    epoxy.request(target, method, body && body.byteLength ? body : null, [...out], undefined),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(\`no answer from \${target.hostname} through the Wisp server \${WISP} in \${REQUEST_TIMEOUT_MS / 1000}s\`)),
        REQUEST_TIMEOUT_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  let data = await new Response(response.body).arrayBuffer();`,
  `  const response = await relayed(target, method, body && body.byteLength ? body : null, [...out]);
  let data = response.body;`,
  "const response = await relayed(",
);

edit(
  "webblox/host.js",
  "  // Roblox limits requests per IP, and the IP it sees is the Wisp server's.\n  if (result.status === 429) throw new Error(`Roblox is rate-limiting the Wisp server (${WISP}). Try again in a minute, or open this page with ?wisp=<another server>.`);",
  "  // Roblox limits requests per IP, and the IP it sees is this Worker's.\n  if (result.status === 429) throw new Error(\"Roblox is rate-limiting this site. Try again in a minute.\");",
  "rate-limiting this site",
);

edit(
  "webblox/host.js",
  "  await controlled();\n  await transport;\n  const placeId =",
  "  await controlled();\n  const placeId =",
  "const placeId =",
);

// The comments that called the relay epoxy are now wrong; keep them true.
edit(
  "webblox/host.js",
  "// page, not www.roblox.com, and epoxy sets length and host itself.",
  "// page, not www.roblox.com, and the relay sets length and host itself.",
  "the relay sets length and host itself",
);

edit(
  "webblox/host.js",
  "// Dropped from what Roblox sent: epoxy already decoded the body, the cookies",
  "// Dropped from what Roblox sent: the relay already decoded the body, the cookies",
  "the relay already decoded the body",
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

// Search answered with one page of forty games and then stopped at thirty, so anything Roblox
// ranked past that was unreachable from the box. The API hands back a token for the next page;
// this walks it, which is what "more games" means here.
const CURATED = JSON.parse(readFileSync(fileURLToPath(new URL("./games.json", import.meta.url)), "utf8"));
if (!Array.isArray(CURATED) || CURATED.length < 20) {
  console.error("[patch] games.json needs at least 20 entries");
  process.exit(64);
}
edit(
  "webblox/host.js",
  `async function searchGames(query, limit = 30) {
  const params = new URLSearchParams({
    searchQuery: query,
    pageToken: "",
    sessionId: crypto.randomUUID(),
    pageType: "all",
  });
  const search = await robloxJson(\`https://apis.roblox.com/search-api/omni-search?\${params}\`);
  const games = (search.searchResults ?? [])
    .filter((group) => group.contentGroupType === "Game")
    .flatMap((group) => group.contents ?? [])
    .filter((game) => game.rootPlaceId && game.universeId)
    .slice(0, limit);
  if (!games.length) return [];
  const thumbs = await gameThumbs([...new Set(games.map((game) => String(game.universeId)))]);
  return games.map((game) => ({
    placeId: String(game.rootPlaceId),
    universeId: String(game.universeId),
    name: game.name,
    creator: game.creatorName,
    players: game.playerCount,
    thumb: thumbs.get(String(game.universeId)) ?? null,
  }));
}`,
  `async function searchGames(query, limit = 30, useCurated = true) {
  const sessionId = crypto.randomUUID();
  // The short list goes first when the query names one of its games: Roblox's ranking puts
  // clones and event re-uploads beside the real experience.
  const matches = useCurated ? curatedMatches(query) : [];
  const curated = matches.length ? await curatedGames(matches, false).catch(() => []) : [];
  // Seeded with the curated ids, so a game that is also on the first API page is not repeated
  // lower down: it stays where the short list put it.
  const seen = new Set(curated.map((game) => game.universeId));
  const raw = [];
  let token = "";
  let answered = 0;
  // Roblox answers forty games per page and hands back a token for the next, which the old
  // version never asked for: a search found thirty games however many matched.
  for (let page = 0; page < 4 && curated.length + raw.length < limit; page += 1) {
    const params = new URLSearchParams({ searchQuery: query, pageToken: token, sessionId, pageType: "all" });
    let search;
    try {
      search = await robloxJson(\`https://apis.roblox.com/search-api/omni-search?\${params}\`);
      answered += 1;
    } catch (error) {
      // A failed page costs that page. A search that got no page at all failed, even when the
      // short list has a match: one or two cards would look like the whole answer.
      if (!answered) throw error;
      break;
    }
    for (const group of search.searchResults ?? []) {
      if (group.contentGroupType !== "Game") continue;
      for (const game of group.contents ?? []) {
        if (!game.rootPlaceId || !game.universeId) continue;
        const universeId = String(game.universeId);
        if (seen.has(universeId)) continue;
        seen.add(universeId);
        raw.push({
          placeId: String(game.rootPlaceId),
          universeId,
          name: game.name,
          creator: game.creatorName,
          players: game.playerCount,
          thumb: null,
        });
        if (curated.length + raw.length >= limit) break;
      }
      if (curated.length + raw.length >= limit) break;
    }
    token = search.nextPageToken ?? "";
    if (!token) break;
  }
  const results = [...curated, ...raw].slice(0, limit);
  if (!results.length) return [];
  const thumbs = await gameThumbs([...new Set(results.map((game) => game.universeId))]);
  for (const game of results) game.thumb = thumbs.get(game.universeId) ?? null;
  return results;
}`,
  "one or two cards would look like the whole answer",
);

// The short-list row is fetched alongside the feed rather than after it, so its two requests
// never sit in front of the first card.
edit(
  "webblox/host.js",
  "async function homeRows() {\n  const response = await robloxJson(",
  "async function homeRows() {\n  const curatedPending = curatedRow();\n  const response = await robloxJson(",
  "const curatedPending = curatedRow();",
);

// The quick suggestions fire on every keystroke, so they keep one page and skip the short list.
edit(
  "webblox/host.js",
  "const games = await searchGames(query, 10);",
  "const games = await searchGames(query, 10, false);",
  "searchGames(query, 10, false)",
);

edit(
  "webblox/host.js",
  "const games = await searchGames(query);",
  "const games = await searchGames(query, 120);",
  "searchGames(query, 120)",
);

// The short list behind the "Good games" row and the curated-first search ordering. The data
// lives in games.json in this repository, so it survives every build from the same source; the
// ids are the real experiences, and names and player counts come from the live games API.
edit(
  "webblox/host.js",
  "// 16:9 card art for a batch of universes, keyed by universe id.\nasync function gameThumbs(universeIds) {",
  `// Games worth finding first. Roblox's own ranking mixes clones and event re-uploads in with
// the real experience; this list keeps a search for one of them on the real one, and gives the
// home page a row that is fun before it is algorithmic.
const CURATED_GAMES = ${JSON.stringify(CURATED)};
const CURATED_ROW_TITLE = "Good games";

async function curatedGames(only = CURATED_GAMES, withArt = true) {
  if (!only.length) return [];
  const ids = only.map((game) => game.universeId);
  const [details, thumbs] = await Promise.all([
    robloxJson(\`https://games.roblox.com/v1/games?universeIds=\${ids.join(",")}\`).catch(() => ({ data: [] })),
    withArt ? gameThumbs(ids) : Promise.resolve(new Map()),
  ]);
  const live = new Map((details.data ?? []).map((entry) => [String(entry.id ?? entry.universeId), entry]));
  return only
    .map((game) => {
      const detail = live.get(game.universeId);
      const placeId = String(detail?.rootPlaceId ?? game.placeId);
      if (!/^[1-9]\\d{0,18}$/.test(placeId)) return null;
      return {
        placeId,
        universeId: game.universeId,
        name: detail?.name || game.name,
        creator: detail?.creator?.name || null,
        players: detail?.playing,
        thumb: thumbs.get(game.universeId) ?? null,
      };
    })
    .filter(Boolean);
}

async function curatedRow() {
  return { title: CURATED_ROW_TITLE, games: await curatedGames() };
}

// Queries that say nothing about a particular game. Hoisting on one of these put Theme Park
// Tycoon above Roblox's actual top result for "the".
const CURATED_STOP_WORDS = new Set([
  "the", "and", "for", "you", "your", "with", "from", "this", "that", "game", "games",
  "fun", "best", "play", "free", "roblox", "new",
]);

// A query has to name the game, not be a piece of a word inside its title: the start of the
// name or of one of its words, never any substring. A query with a space in it is specific
// enough to match anywhere ("natural disaster" in Natural Disaster Survival).
function curatedMatches(query) {
  const wanted = query.trim().toLowerCase();
  if (wanted.length < 3 || CURATED_STOP_WORDS.has(wanted)) return [];
  const spaced = wanted.includes(" ");
  return CURATED_GAMES.filter((game) => {
    const name = game.name.toLowerCase();
    if (spaced) return name.includes(wanted);
    return name.split(/[^a-z0-9']+/).some((word) => word.startsWith(wanted));
  });
}

// 16:9 card art for a batch of universes, keyed by universe id.
async function gameThumbs(universeIds) {`,
  "const CURATED_GAMES = ",
);


// Card art used to be the CDN URL, which the page's own service worker intercepted. A proxied
// copy has no such worker (Scramjet owns the scope), and asking the CDN for 88 images over the
// proxy's own transport left every one of them pending. /cdnfetch is the route this deployment
// already serves thumbnails from, so the URLs point at it directly: same-origin everywhere, and
// it is a plain fetch rather than an image stream through the relay.
edit(
  "webblox/host.js",
  `    const image = entry.thumbnails?.find((thumb) => thumb.state === "Completed" && thumb.imageUrl);\n    if (image) map.set(String(entry.universeId), image.imageUrl);`,
  `    const image = entry.thumbnails?.find((thumb) => thumb.state === "Completed" && thumb.imageUrl);\n    // Through /cdnfetch, so the bytes come from this deployment's own route whether the page\n    // is served here or proxied by another origin.\n    if (image) map.set(String(entry.universeId), \`\${location.origin}/cdnfetch?url=\${encodeURIComponent(image.imageUrl)}\`);`,
  "/cdnfetch?url=\${encodeURIComponent(image.imageUrl)}",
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
      // The thumb is /cdnfetch?url=…, so the size is in the encoded URL, not the path.
      const small = "%2F480%2F270%2F";
      if (game.thumb.includes(small)) {
        image.src = game.thumb.replace(small, "%2F768%2F432%2F");
        image.addEventListener("error", () => { image.src = game.thumb; }, { once: true });
      }
      dialogArt.append(image);
    }`,
  'game.thumb.replace(small, "%2F768%2F432%2F")',
);

// Roblox answers a password sign-in from Cloudflare's addresses with a CAPTCHA or a
// two-step code, and the mirror's own form cannot draw either. The site has a sign-in
// window (/proxy/) that is Roblox's real login page: it shows the CAPTCHA and takes
// the code, and its cookie jar is on this origin, so the mirror adopts the session.
// The prompt now offers that window and points at it when a challenge arrives.
const PROXY_BUTTON = "Open Roblox's sign-in window";

edit(
  "webblox/host.js",
  `const CHALLENGE_HELP = {
  captcha: "Roblox wants a CAPTCHA to finish a password sign-in, and only roblox.com can show it. Use Sign in with Roblox above.",
  captchav2: "Roblox wants a CAPTCHA to finish a password sign-in, and only roblox.com can show it. Use Sign in with Roblox above.",
  twostepverification: "This account has 2-step verification. Use Sign in with Roblox above, which can take the code.",
};`,
  `const CHALLENGE_CAPTCHA =
  "Roblox wants a CAPTCHA before it accepts this password. Press Open Roblox's sign-in window above: Roblox's own page can show the CAPTCHA there, and this page takes the session when it is done.";
const CHALLENGE_TWO_STEP =
  "This account needs a two-step code. Press Open Roblox's sign-in window above: Roblox's own page can take the code there, and this page takes the session when it is done.";
const CHALLENGE_HELP = {
  captcha: CHALLENGE_CAPTCHA,
  captchav2: CHALLENGE_CAPTCHA,
  twostepverification: CHALLENGE_TWO_STEP,
};

// The error carries a flag, so the submit handler can put the cursor on the control
// that finishes a challenged sign-in instead of leaving the user at the message.
function challengeError(type) {
  const error = new Error(challengeHelp(type));
  error.challenge = true;
  return error;
}`,
  "function challengeError(type)",
);

edit(
  "webblox/host.js",
  'return CHALLENGE_HELP[type] ?? `Roblox wants a "${type}" check before it accepts a password. Use Sign in with Roblox above.`;',
  'return CHALLENGE_HELP[type] ?? "Roblox wants an extra check this window cannot show. Press Open Roblox\'s sign-in window above to finish in Roblox\'s own page.";',
  "Press Open Roblox's sign-in window above to finish in",
);

edit(
  "webblox/host.js",
  'if (work.next) throw new Error(challengeHelp(work.next));',
  'if (work.next) throw challengeError(work.next);',
  'throw challengeError(work.next)',
);

edit(
  "webblox/host.js",
  'if (challenge) throw new Error(challengeHelp(challenge.type));',
  'if (challenge) throw challengeError(challenge.type);',
  'throw challengeError(challenge.type)',
);

// There is deliberately no test of the engine's 2 GiB WebAssembly allocation: a
// probe has to make that reservation itself, so it can fail where the engine's own
// allocation would have succeeded. See the README for the measurements.

// The prompt's sign-in-window control is display:none in the client's own
// markup, and the copy sends a challenged sign-in to a proxy browser the reader has
// not opened. Both are rewritten: the window is the normal way past the CAPTCHA.
edit(
  "webblox/host.js",
  `<p>Sign in with your Roblox username and password, or in this site's proxy browser. Either way the session ends up here, so there is no cookie to copy.</p>`,
  `<p>Sign in with your Roblox username and password, or in Roblox's own login window. The session stays in this browser, so there is no cookie to copy.</p>`,
  "so there is no cookie to copy.",
);

edit(
  "webblox/host.js",
  `<p>Roblox asks some sign-ins for a CAPTCHA or a two-step code; only the proxy browser can show those.</p>`,
  `<p>If Roblox asks for a CAPTCHA, sign in at <a href="https://www.roblox.com/login" target="_blank" rel="noopener noreferrer">roblox.com</a> in a normal tab and paste the <code>.ROBLOSECURITY</code> cookie below.</p>`,
  "https://www.roblox.com/login",
);

edit(
  "webblox/host.js",
  `<p class="start"><button style="display: none;" type="button" class="proxy"><i class="fa-brands fa-roblox" aria-hidden="true"></i>Sign in with Roblox</button></p>`,
  `<p class="start"><button type="button" class="proxy"><i class="fa-brands fa-roblox" aria-hidden="true"></i>${PROXY_BUTTON}</button></p>
        <p class="proxy-note">Roblox's own login page, which can show its CAPTCHA and two-step code. Keep that window open until this page says you are signed in.</p>`,
  "class=\"proxy-note\"",
);

edit(
  "webblox/host.js",
  `        ? 'Finish signing in in the window that opened (choose "Email me a One Time Code"). This page takes the session over as soon as Roblox sets it.'`,
  `        ? 'Finish signing in in the window that opened. It is the real Roblox login page, which can show a CAPTCHA and a two-step code; this page takes the session over as soon as Roblox sets it.'`,
  "It is the real Roblox login page",
);

edit(
  "webblox/host.js",
  'Allow pop-ups for this site, then press Sign in with Roblox again.',
  'Allow pop-ups for this site, then press Open Roblox\'s sign-in window again.',
  "then press Open Roblox's sign-in window again",
);

edit(
  "webblox/host.js",
  "then press Sign in with Roblox again, or paste your cookie.",
  "then press Open Roblox's sign-in window again, or paste your cookie.",
  "or paste your cookie.",
);

edit(
  "webblox/host.js",
  `    start.addEventListener("click", async () => {
      error.textContent = "";
      start.disabled = true;`,
  `    start.addEventListener("click", async () => {
      error.textContent = "";
      start.classList.remove("attention");
      start.disabled = true;`,
  "start.classList.remove(\"attention\");",
);

edit(
  "webblox/host.js",
  `      } catch (err) {
        working.textContent = "";
        submit.disabled = false;
        start.disabled = false;
        useCookie.disabled = false;
        password.value = "";
        return fail(err?.message || String(err));
      }`,
  `      } catch (err) {
        working.textContent = "";
        submit.disabled = false;
        start.disabled = false;
        useCookie.disabled = false;
        password.value = "";
        fail(err?.message || String(err));
        // A challenge is not a dead end: the sign-in window is Roblox's own page and
        // can show the CAPTCHA or take the code. Put the cursor on that control.
        if (err?.challenge) {
          start.classList.add("attention");
          start.focus();
        }
        return;
      }`,
  "start.classList.add(\"attention\");",
);

// Choosing Sign in should show the webported roblox.com at once, not a form whose
// password can be challenged. The menu opens the window inside its click (a later
// window.open is blocked), the prompt starts the wait that already exists, and the
// proxy's cookie jar supplies the session without a copy step.
edit(
  "webblox/host.js",
  '  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;\n}',
  `  return \`popup=yes,width=\${width},height=\${height},left=\${left},top=\${top}\`;
}

let pendingSignInWindow = null;

function signInWindow() {
  let popup = null;
  try {
    popup = window.open("about:blank", "_blank", popupFeatures());
  } catch {
    popup = null;
  }
  if (!popup) return null;
  try {
    popup.document.title = "Roblox";
    popup.document.body.style.cssText = "font:16px system-ui,sans-serif;padding:24px;color:#14151a";
    popup.document.body.textContent = "Opening Roblox…";
  } catch {
    // A browser that will not let this page paint the blank window.
  }
  return popup;
}`,
  "function signInWindow",
);

// A page in another site's frame (the GitHub Pages shell) cannot use a popup for
// the sign-in. The frame gets its own storage partition, a popup gets another, and
// this origin's COOP header cuts the opener; the frame never sees the cookie the
// popup sets. The login page goes in a layer of this page instead: it is the same
// origin and the same partition, so proxySession() reads the jar it fills.
edit(
  "webblox/host.js",
  "function signInWindow() {\n  let popup = null;",
  `// The login page in this page, for a viewer that cannot open a popup.
let openSignInLayer = null;

function framedSignIn() {
  if (openSignInLayer && !openSignInLayer.closed) return openSignInLayer;
  const layer = document.createElement("div");
  layer.className = "signin-layer";
  layer.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:#fff";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", "Roblox sign-in");
  const frame = document.createElement("iframe");
  frame.title = "Roblox sign-in";
  frame.setAttribute("allow", "clipboard-read; clipboard-write; publickey-credentials-get");
  frame.style.cssText = "width:100%;height:100%;border:0;background:#fff";
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Close sign-in");
  close.textContent = "\u00d7";
  close.style.cssText = "position:absolute;top:10px;right:12px;z-index:2;width:38px;height:38px;border:1px solid #c7cbd4;border-radius:19px;background:#fff;color:#14151a;font:20px/1 system-ui,sans-serif;cursor:pointer";
  layer.append(frame, close);
  document.body.append(layer);
  // Escape must work wherever focus sits, including the login form's own
  // document and the frames it nests (keydown does not cross frame boundaries).
  const onKey = (event) => {
    if (event.key === "Escape") handle.close();
  };
  const armed = new WeakSet();
  const arm = (doc) => {
    try {
      if (!doc || armed.has(doc)) return;
      armed.add(doc);
      doc.addEventListener("keydown", onKey, true);
      for (const inner of doc.querySelectorAll("iframe")) {
        inner.addEventListener("load", () => arm(inner.contentDocument));
        arm(inner.contentDocument);
      }
    } catch {}
  };
  layer.tabIndex = -1;
  layer.addEventListener("keydown", onKey);
  frame.addEventListener("load", () => arm(frame.contentDocument));
  const armTimer = setInterval(() => arm(frame.contentDocument), 800);
  close.focus();
  const handle = {
    closed: false,
    location: {
      href: "about:blank",
      replace(url) {
        this.href = new URL(url, location.href).href;
        frame.src = this.href;
      },
    },
    close() {
      if (handle.closed) return;
      handle.closed = true;
      openSignInLayer = null;
      clearInterval(armTimer);
      layer.remove();
    },
    focus() {
      frame.focus();
    },
  };
  close.addEventListener("click", () => handle.close());
  openSignInLayer = handle;
  return handle;
}

// The blank window is painted before the proxy is asked for its URL, so the user
// never sees a flash of about:blank. Call this inside a click handler.
function signInWindow() {
  // A framed page cannot use a popup: see framedSignIn.
  if (window.top !== window.self) return framedSignIn();
  let popup = null;`,
  "function framedSignIn()",
);

edit(
  "webblox/host.js",
  'function askForSession(expired) {',
  'function askForSession(expired, launched = null, ignore = null) {',
  "ignore = null",
);

edit(
  "webblox/host.js",
  "      accepted = await waitForProxySession(stopped);",
  "      accepted = await waitForProxySession(stopped, ignore, opened ? popup : null);",
  "waitForProxySession(stopped, ignore, opened ? popup : null)",
);

// A user who closes the sign-in window gets an accurate message, not "timed out".
edit(
  "webblox/host.js",
  `      if (!accepted) {
        showForm();
        return fail("No session arrived from the proxy browser. Finish signing in there, then press the button again, or paste your cookie.");
      }`,
  `      if (!accepted) {
        showForm();
        if (opened && popup.closed) return fail("The sign-in window closed before Roblox finished.");
        return fail("No session arrived from the proxy browser. Finish signing in there, then press the button again, or paste your cookie.");
      }`,
  "The sign-in window closed before Roblox finished.",
);

// A rejected candidate must not take the active account with it. The wait keeps a
// snapshot of the session it started with and puts it back if Roblox says no.
edit(
  "webblox/host.js",
  `async function trySession(value, manual) {
  storeSession(value, manual);
  if (await sessionAccepted()) {
    localStorage.removeItem(LOGGED_OUT_KEY);
    return true;
  }
  forgetSession();
  return false;
}`,
  `async function trySession(value, manual, restore = null) {
  const previous = restore?.value ?? null;
  const previousManual = restore?.manual === true;
  const fallback = () => {
    if (restore && previous) storeSession(previous, previousManual);
    else forgetSession();
  };
  storeSession(value, manual);
  try {
    if (await sessionAccepted()) {
      localStorage.removeItem(LOGGED_OUT_KEY);
      return true;
    }
  } catch (error) {
    fallback();
    throw error;
  }
  fallback();
  return false;
}`,
  "const previous = restore?.value",
);

edit(
  "webblox/host.js",
  `async function waitForProxySession(stopped) {
  let tried = null;
  const deadline = Date.now() + SIGNIN_WAIT_MS;
  while (!stopped.now && Date.now() < deadline) {
    await sleep(SIGNIN_POLL_MS);
    if (stopped.now) return false;
    const value = await proxySession();
    if (!value || value === tried) continue;
    tried = value;
    try {
      if (await trySession(value, false)) return true;
    } catch {
      // Roblox is unreachable right now; keep watching for another cookie.
    }
  }
  return false;
}`,
  `async function waitForProxySession(stopped, ignore = null, popup = null) {
  let tried = null;
  let failures = 0;
  let failedValue = null;
  const previous = savedSession();
  const previousManual = localStorage.getItem(MANUAL_KEY) === "1";
  // The proxy URL is same-origin, but the popup can still be about:blank for the
  // first moment. Decide once it has had a second to navigate; a window from
  // another origin can look closed once its opener is cut off.
  let watch = null;
  const deadline = Date.now() + SIGNIN_WAIT_MS;
  while (!stopped.now && Date.now() < deadline) {
    await sleep(SIGNIN_POLL_MS);
    if (stopped.now) return false;
    if (watch === null) {
      try {
        watch = !!popup && new URL(popup.location.href).origin === location.origin;
      } catch {
        watch = false;
      }
    }
    if (watch && popup?.closed) return false;
    const value = await proxySession();
    if (!value || value === tried || value === ignore) continue;
    try {
      if (await trySession(value, false, { value: previous, manual: previousManual })) return true;
      tried = value;
      failures = 0;
      failedValue = null;
    } catch {
      // Roblox is unreachable right now; retry this cookie a few times, then let
      // a later cookie have a turn instead of asking once a second for ten minutes.
      if (failedValue !== value) {
        failedValue = value;
        failures = 0;
      }
      failures += 1;
      if (failures >= 3) {
        tried = value;
        failures = 0;
        failedValue = null;
      }
    }
  }
  return false;
}`,
  "value === ignore",
);

edit(
  "webblox/host.js",
  `      try {
        // Never a blank flash while the proxy is asked for its login page.
        popup.document.title = "Roblox";
        popup.document.body.style.cssText = "font:16px system-ui,sans-serif;padding:24px;color:#14151a";
        popup.document.body.textContent = "Opening Roblox…";
      } catch {
        // A browser that will not let this page paint the blank window.
      }`,
  "      // signInWindow painted the blank window already; do not paint it twice.",
  "signInWindow painted the blank window already",
);

edit(
  "webblox/host.js",
  `      // Opened from the click, before any await: a pop-up opened later is blocked.
      const popup = window.open("about:blank", "_blank", popupFeatures());`,
  `      // Opened from the click, before any await: a pop-up opened later is blocked.
      const popup = pendingSignInWindow && !pendingSignInWindow.closed ? pendingSignInWindow : signInWindow();
      pendingSignInWindow = null;`,
  "pendingSignInWindow = null;",
);

edit(
  "webblox/host.js",
  `    document.body.append(shade);
    username.focus();`,
  `    document.body.append(shade);
    if (launched) {
      // The account menu already opened the window inside its click, so start the
      // same wait the window button runs; the user only has to sign in there.
      pendingSignInWindow = launched;
      form.hidden = true;
      waiting.hidden = false;
      waitingText.textContent = "Opening Roblox's own login page…";
      start.click();
    } else {
      username.focus();
    }`,
  "Opening Roblox's own login page…",
);

edit(
  "webblox/host.js",
  `  addAccountButton.addEventListener("click", async () => {
    current += 1;
    profileRequest += 1;`,
  `  addAccountButton.addEventListener("click", async () => {
    // The webported roblox.com opens from this click; the prompt then watches its
    // cookie jar, so the .ROBLOSECURITY it holds is plugged in with no copy step.
    const launched = signInWindow();
    // When an account is already in use, the jar's cookie is that account, so the
    // wait ignores it and adds only the new cookie the window sets. Signed out,
    // there is nothing to protect and a valid cookie already in the jar may be used.
    const baseline = sessionAvailable ? await proxySession() : null;
    current += 1;
    profileRequest += 1;`,
  "const baseline = sessionAvailable ? await proxySession() : null;",
);

edit(
  "webblox/host.js",
  "      await askForSession(previousSession !== null);",
  "      await askForSession(previousSession !== null, launched, baseline);",
  "askForSession(previousSession !== null, launched, baseline)",
);

// A Worker keeps only a handful of raw sockets open at once, and Scramjet asks for
// dozens of scripts at once; the connections past the cap fail during the TLS
// handshake, so the login page's form stayed empty on the first visit. The sign-in
// page therefore sends its HTTP through /proxyfetch, which is one ordinary fetch()
// per resource and has no socket cap. WebSockets keep the Wisp relay: they are few,
// and the login form does not need one.
// The worker injection's source-map call runs before its helper exists in the
// worker, so the CAPTCHA worker failed with "$scramjet$pushsourcemap is not
// defined". The sign-in page does not need source maps; turn them off there.
edit(
  "proxy/main.ts",
  "    scramjetConfig: defaultConfig,",
  "    scramjetConfig: {\n      ...defaultConfig,\n      flags: { ...defaultConfig.flags, sourcemaps: false },\n    },",
  "sourcemaps: false",
);

// The proxied Roblox page may offer a passkey; the frame has to pass the
// permission down, or the page logs a NotAllowedError and the option fails.
edit(
  "proxy/index.html",
  '<iframe id="browser" title="Roblox sign-in page"></iframe>',
  '<iframe id="browser" title="Roblox sign-in page" allow="publickey-credentials-get; clipboard-read; clipboard-write"></iframe>',
  "publickey-credentials-get; clipboard-read",
);

// The sign-in browser's address bar must also accept Roblox's HUMAN Security
// challenge hosts, not only roblox.com and Arkose.
edit(
  "proxy/main.ts",
  "const ALLOWED_HOST = /(^|\\.)(roblox\\.com|rbxcdn\\.com|robloxlabs\\.com|arkoselabs\\.com|funcaptcha\\.com)$/i;",
  "const ALLOWED_HOST = /(^|\\.)(roblox\\.com|rbxcdn\\.com|robloxlabs\\.com|arkoselabs\\.com|funcaptcha\\.com|perimeterx\\.net|px-cdn\\.net|px-cloud\\.net|pxchk\\.net|px-client\\.net|hsprotect\\.net)$/i;",
  "px-cloud\\.net",
);

edit(
  "proxy/main.ts",
  `async function start(): Promise<void> {`,
  `type SignInTransport = {
  init(): Promise<void>;
  ready: boolean;
  connect: (...args: any[]) => any;
  request: (...args: any[]) => Promise<any>;
};

function b64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function unb64(text: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)));
}

function signInTransport(): SignInTransport {
  // WebSockets still use the Wisp relay; HTTP does not, because a page this heavy
  // asks for more raw sockets than a Worker may hold. Epoxy now serves only those
  // sockets, so it initializes lazily and cannot stop the form loading.
  const sockets = new EpoxyTransport({ wisp: wispUrl() });
  return {
    ready: true,
    init: async () => {
      try {
        await sockets.init();
      } catch {}
    },
    connect: (...args) => sockets.connect(...args),
    async request(remote, method, body, headers, signal) {
      const url = new URL("/proxyfetch", location.origin);
      url.searchParams.set("url", remote.href);
      const meta = new Headers();
      meta.set("x-blox-method", method);
      meta.set("x-blox-headers", b64(JSON.stringify(headers)));
      let payload: BodyInit | null = body;
      if (payload && typeof payload !== "string" && !(payload instanceof Blob) && !(payload instanceof ArrayBuffer)) {
        payload = await new Response(payload).arrayBuffer();
      }
      const send = () => fetch(url, { method: "POST", headers: meta, body: payload, signal, credentials: "omit" });
      let response: Response;
      try {
        response = await send();
      } catch (error) {
        if (signal?.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
        response = await send();
      }
      let list: [string, string][] = [];
      try {
        const parsed = JSON.parse(unb64(response.headers.get("x-blox-headers") ?? ""));
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
      return {
        status: Number(response.headers.get("x-blox-status") ?? response.status),
        statusText: decodeURIComponent(response.headers.get("x-blox-status-text") ?? ""),
        headers: list,
        body: response.body ?? new ArrayBuffer(0),
      };
    },
  };
}

async function start(): Promise<void> {`,
  "function signInTransport(): SignInTransport",
);

// The controller does not call the transport's init, and a socket opened before
// the wasm is ready threw "epoxyhandlers_new". Start the engine here and make every
// socket wait for it. A failed load is logged, not swallowed: the form still works
// without WebSockets, but the reason must be visible.
edit(
  "proxy/main.ts",
  `  const sockets = new EpoxyTransport({ wisp: wispUrl() });
  return {
    ready: true,
    init: async () => {
      try {
        await sockets.init();
      } catch {}
    },
    connect: (...args) => sockets.connect(...args),`,
  `  const sockets = new EpoxyTransport({ wisp: wispUrl() });
  const socketsReady = sockets.init().catch((error: unknown) => {
    console.warn("[blox] WebSocket transport failed:", error);
  });
  return {
    ready: false,
    init: async () => {
      await socketsReady;
    },
    connect: (...args) => sockets.connect(...args),`,
  "const socketsReady = sockets.init()",
);

edit(
  "proxy/main.ts",
  `    transport: new EpoxyTransport({ wisp: wispUrl() }),`,
  `    transport: signInTransport(),`,
  "transport: signInTransport()",
);

// Finish the engine load before the first page frame. The controller opens sockets
// synchronously, so its transport must already exist.
edit(
  "proxy/main.ts",
  `  const controller = new Controller({
    serviceworker,
    transport: signInTransport(),`,
  `  const transport = signInTransport();
  const controller = new Controller({
    serviceworker,
    transport,`,
  "const transport = signInTransport()",
);

edit(
  "proxy/main.ts",
  `  await controller.wait();
  installBloxSignIn(controller, { base: location.href });`,
  `  await controller.wait();
  installBloxSignIn(controller, { base: location.href });
  // The WebSocket engine loads a separate wasm file; finish that before the first
  // page frame, or the controller opens a socket while the engine is undefined.
  await transport.init();`,
  "await transport.init();",
);

// The CAPTCHA decision is made by Roblox and HUMAN Security, so a failed hold leaves no
// trace in the UI beyond "try again". The sign-in window records the challenge traffic
// (the answer it sends and the reply it gets) in a small panel with a Copy button.
edit(
  "proxy/main.ts",
  'import { installBloxSignIn } from "../integrations/scramjet/signin";',
  `import { installBloxSignIn } from "../integrations/scramjet/signin";
import {
  answerPreview,
  armCaptchaLog,
  captchaTraffic,
  captchaVerdict,
  noteCaptcha,
  readPreview,
} from "./captcha-log";`,
  "captchaTraffic",
);

edit(
  "proxy/main.ts",
  `      const send = () => fetch(url, { method: "POST", headers: meta, body: payload, signal, credentials: "omit" });`,
  `      const watched = method !== "HEAD" && captchaTraffic(remote);
      const verdict = captchaVerdict(remote);
      const sent = watched ? answerPreview(payload) : "";
      const send = () => fetch(url, { method: "POST", headers: meta, body: payload, signal, credentials: "omit" });`,
  "const watched = method !== \"HEAD\" && captchaTraffic(remote);",
);

// Read the reply only for the calls that carry the decision. The stream is copied, so
// the page below still receives every byte of the original.
edit(
  "proxy/main.ts",
  `      return {
        status: Number(response.headers.get("x-blox-status") ?? response.status),
        statusText: decodeURIComponent(response.headers.get("x-blox-status-text") ?? ""),
        headers: list,
        body: response.body ?? new ArrayBuffer(0),
      };`,
  `      const status = Number(response.headers.get("x-blox-status") ?? response.status);
      let answer = "";
      // Response.body is a read-only accessor: the copy is returned from a local, not
      // by assigning to it. Assigning leaves the original stream locked and the page
      // gets no body at all.
      let replyBody: ReadableStream<Uint8Array> | ArrayBuffer = response.body ?? new ArrayBuffer(0);
      if (verdict && response.body) {
        try {
          const [copy, keep] = response.body.tee();
          replyBody = keep;
          answer = await readPreview(copy);
        } catch {
          // A body that cannot be copied still reaches the page below.
        }
      }
      if (watched) noteCaptcha(method, remote.href, status, sent, answer, list);
      return {
        status,
        statusText: decodeURIComponent(response.headers.get("x-blox-status-text") ?? ""),
        headers: list,
        body: replyBody,
      };`,
  "body: replyBody,",
);

edit(
  "proxy/main.ts",
  `  installBloxSignIn(controller, { base: location.href });`,
  `  installBloxSignIn(controller, { base: location.href });
  // A challenge opens its own frame; the log panel appears while it is on screen.
  armCaptchaLog();`,
  "armCaptchaLog();",
);

edit(
  "proxy/main.ts",
  `  const frame = controller.createFrame(frameElement);
  frame.go(address.value);`,
  `  const frame = controller.createFrame(frameElement);
  // A blank frame gets a hint, never a timer reload: a CAPTCHA can take longer
  // than a blank check, and reloading the frame wipes the answer and starts the
  // challenge again.
  const blank = () => {
    let doc: Document | null = null;
    try {
      doc = frameElement.contentDocument;
    } catch {
      doc = null;
    }
    if (!doc) return false;
    if (doc.querySelector("iframe[src*='px-'], iframe[src*='captcha'], iframe[src*='hsprotect'], iframe[src*='arkose'], [id*='captcha'], [class*='captcha']")) return false;
    const app = doc.querySelector("#react-login-web-app");
    return !!app && app.childElementCount === 0;
  };
  setTimeout(() => {
    if (blank()) status.textContent = "The login page did not finish loading. Press Go to load it again.";
  }, 25_000);
  frame.go(address.value);`,
  "The login page did not finish loading. Press Go to load it again.",
);

edit(
  "proxy/main.ts",
  `  status.textContent = "Roblox sign-in is ready. This browser only connects to Roblox and its CAPTCHA provider.";`,
  `  status.textContent = "Roblox's own login page is below. It can show Roblox's CAPTCHA and two-step code; keep this window open until the game page signs you in.";`,
  "Roblox's own login page is below",
);

edit(
  "proxy/main.ts",
  'status.textContent = "Roblox sign-in is ready.";',
  'status.textContent = "Roblox\'s own login page is below. It can show Roblox\'s CAPTCHA and two-step code.";',
  "login page is below. It can show Roblox's CAPTCHA",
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
  'if (url.pathname === "/cdnfetch") return handleCdn(request);\n    if (url.pathname === "/proxyfetch") return handleProxyFetch(request);\n    if (url.pathname.startsWith("/proxy/~/sj/")) {\n      const asset = proxyAssetPath(url.pathname, url.origin);\n      if (!asset) return new Response("not found", { status: 404 });\n      return env.ASSETS.fetch(new Request(new URL(`/proxy${asset}`, url.origin)));\n    }\n    if (url.pathname.startsWith("/wisp/")) return handleWisp(request);',
  "handleProxyFetch",
);

edit(
  "src/worker.ts",
  'import { handleCdn } from "./cdn";',
  'import { handleCdn } from "./cdn";\nimport { proxyAssetPath } from "./proxy-asset";',
  "proxyAssetPath",
);

edit(
  "src/worker.ts",
  'import { handleCdn } from "./cdn";',
  'import { handleCdn } from "./cdn";\nimport { handleProxyFetch } from "./fetchproxy";',
  "handleProxyFetch",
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
  const curatedPending = curatedRow();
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

// Appearance is read in the head, ahead of the stylesheet, so a dark setting cannot paint the
// light page first. Its picker is a row in the account menu, next to the accent one.
copyFileSync(fileURLToPath(new URL("./appearance.js", import.meta.url)), `${work}/webblox/appearance.js`);
edit(
  "webblox/index.html",
  '<link rel="stylesheet" href="host.css">',
  '<script src="appearance.js"></script>\n  <link rel="stylesheet" href="host.css">',
  'src="appearance.js"',
);
edit(
  "webblox/host.js",
  '          </label>\n          <button type="button" class="account-menu-action logout-account" hidden>',
  `          </label>
          <label class="theme-picker" for="appearance-select">
            <span><i class="fa-solid fa-circle-half-stroke" aria-hidden="true"></i>Appearance</span>
            <select id="appearance-select" aria-label="Choose appearance">
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">System</option>
            </select>
          </label>
          <button type="button" class="account-menu-action logout-account" hidden>`,
  'id="appearance-select"',
);

// The tab cloak and its panic key ship as their own file the page loads first, so it can
// hold the tab title from the start and nothing in the fork has to know it exists beyond
// the one script tag.
copyFileSync(fileURLToPath(new URL("./cloak.js", import.meta.url)), `${work}/webblox/cloak.js`);
edit(
  "webblox/index.html",
  '<script type="module" src="host.js"></script>',
  '<script src="cloak.js"></script>\n  <script type="module" src="host.js"></script>',
  'src="cloak.js"',
);

// The resolution controller wraps the loader's own pixel-ratio hook, which only exists once
// the player starts, so it has to be on the page before host.js gets that far.
copyFileSync(fileURLToPath(new URL("./resolution.js", import.meta.url)), `${work}/webblox/resolution.js`);
edit(
  "webblox/index.html",
  '<script src="cloak.js"></script>',
  '<script src="cloak.js"></script>\n  <script src="resolution.js"></script>',
  'src="resolution.js"',
);

// The curated row is added in both home paths: the signed-in feed and the public one.
edit(
  "webblox/host.js",
  `  return {
    continueList: buildGames(continueItems),
    rows: rows
      .filter((row) => !/^favorites$/i.test(row.title))
      .map((row) => ({ title: row.title, games: buildGames(row.items) }))
      .filter((row) => row.games.length),
  };`,
  `  // The same game must not appear twice on one screen. "Good games" goes first, so the
  // feed's own rows give up anything it already shows.
  const curated = await curatedPending;
  const curatedIds = new Set(curated.games.map((game) => game.universeId));
  return {
    continueList: buildGames(continueItems),
    rows: [
      curated,
      ...rows
        .filter((row) => !/^favorites$/i.test(row.title))
        .map((row) => ({
          title: row.title,
          games: buildGames(row.items).filter((game) => !curatedIds.has(game.universeId)),
        }))
        .filter((row) => row.games.length),
    ].filter((row) => row.games.length),
  };`,
  "games: buildGames(row.items).filter((game) => !curatedIds.has(game.universeId))",
);

edit(
  "webblox/host.js",
  `  return sorts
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
    .filter((row) => row.games.length);`,
  `  const curated = await curatedPending;
  const curatedIds = new Set(curated.games.map((game) => game.universeId));
  return [
    curated,
    ...sorts
      .map((row) => ({
        title: row.title,
        games: row.games
          .filter((game) => !curatedIds.has(String(game.universeId)))
          .map((game) => ({
            placeId: String(game.rootPlaceId),
            universeId: String(game.universeId),
            name: game.name || \`Experience \${game.rootPlaceId}\`,
            creator: game.creatorName || null,
            players: game.playerCount,
            thumb: thumbs.get(String(game.universeId)) ?? null,
          })),
      }))
      .filter((row) => row.games.length),
  ].filter((row) => row.games.length);`,
  "!curatedIds.has(String(game.universeId))",
);
// Served through Scramjet — the GitHub Pages shell — the proxy's worker is the only
// service worker this origin can have. The launcher registered its own and threw when
// it could not, which left the page at "Starting…"; the proxy carries every request the
// relay would have, so the page skips its own worker and boots without one.
edit(
  "webblox/host.js",
  `navigator.serviceWorker.addEventListener("message", async (event) => {`,
  `// A proxied copy of this page has no worker of its own: Scramjet's owns the scope and
// carries the engine's traffic, so there is nothing here to listen to.
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener("message", async (event) => {`,
  "if (navigator.serviceWorker) navigator.serviceWorker.addEventListener",
);

edit(
  "webblox/host.js",
  `navigator.serviceWorker.startMessages();`,
  `navigator.serviceWorker?.startMessages();`,
  "serviceWorker?.startMessages()",
);

edit(
  "webblox/host.js",
  `async function controlled() {
  if (!("serviceWorker" in navigator)) throw new Error("This browser has no service worker support.");`,
  `async function controlled() {
  // Behind a proxy there is no worker of our own to register, and none is needed: the
  // proxy's transport already rewrites and carries every request this page makes.
  if (!navigator.serviceWorker) return;
  if (!("serviceWorker" in navigator)) throw new Error("This browser has no service worker support.");`,
  "if (!navigator.serviceWorker) return;",
);

console.log(`[patch] applied ${applied} edit(s)`);

edit(
  "webblox/sw.js",
  "// request is handed to a page in this scope, which sends it over Wisp\n// (host.js) with the Roblox session attached, and the reply comes back here.",
  "// request is handed to a page in this scope, which sends it through the\n// Worker's fetch() relay (/proxyfetch, host.js) with the session attached.",
  "fetch() relay (/proxyfetch, host.js)",
);

edit(
  "webblox/host.js",
  `      cancel.addEventListener("click", () => {
        stopped.now = true;
      });`,
  `      const stop = () => {
        stopped.now = true;
        try {
          popup?.close();
        } catch {}
      };
      // The start button can run again after a timeout; keep one handler.
      if (cancel.bloxStop) cancel.removeEventListener("click", cancel.bloxStop);
      cancel.bloxStop = stop;
      cancel.addEventListener("click", stop);`,
  "popup?.close();",
);

edit(
  "webblox/host.js",
  "// encoded destination, or the encoded URL is appended. Remembered like ?wisp.",
  "// encoded destination, or the encoded URL is appended. Remembered in localStorage.",
  "Remembered in localStorage.",
);

edit(
  "webblox/host.js",
  `// 1. Answers sw.js: every cross-origin request the engine makes arrives here
//    and goes out over Wisp through epoxy, which runs TLS in this page, so the
//    Wisp server never sees the session. Cookies live in a jar in localStorage.`,
  `// 1. Answers sw.js: every cross-origin HTTP request the engine makes arrives
//    here and goes out through the Worker's fetch() relay (/proxyfetch).
//    WebSockets still use Wisp. Cookies live in a jar in localStorage.`,
  "fetch() relay (/proxyfetch)",
);
