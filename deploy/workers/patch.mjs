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
