// Runs the built mirror on this machine, with its own Wisp relay.
//
// Why: the deployed Worker relays through Cloudflare, and Roblox answers a
// password sign-in from a datacenter address with a CAPTCHA, which the mirror
// cannot show. Relayed from this machine the same sign-in goes through, so this
// serves the built page plus the same relay session the Worker runs.
//
//   ./deploy/workers/build.sh          # once, to produce the page
//   bun deploy/local/run.mjs           # then open the printed URL
//
// Engine files (/blox/engine/*) are fetched from Roblox's CDN the way the Worker
// does, so nothing served by the deployment runs on this origin, which holds the
// session jar. Nothing here is exposed beyond 127.0.0.1.
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";

// The protocol, allowlist and close reasons come from the Worker's own copy.
import { UNEXPECTED, UNREACHABLE, VOLUNTARY, WispSession } from "../workers/wisp-core.ts";
import { handleProxyFetch } from "../workers/fetchproxy.ts";
import { proxyAssetPath } from "../workers/proxy-asset.ts";
import { PORT } from "./port.mjs";

const ROOT = resolve(process.env.BLOX_ROOT ?? join(import.meta.dir, "../../deploy-artifacts/weblox/public/blox"));
const PROXY_ROOT = resolve(join(ROOT, "..", "proxy"));

// Roblox's web client, streamed from the CDN the Workers build reads too.
const BINARY_TYPE = "WebClientApp";
const CLIENT_VERSION_URL = `https://clientsettings.roblox.com/v2/client-version/${BINARY_TYPE}`;
const ENGINE_CDN = "https://setup.rbxcdn.com/webclient";
const VERSION_RE = /^version-[0-9a-f]{16}$/;
const ENGINE_PATH = /^[A-Za-z0-9_@ .()+-]+(?:\/[A-Za-z0-9_@ .()+-]+)*$/;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

// The engine needs shared memory, which needs these two headers.
const headers = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
  "cross-origin-resource-policy": "cross-origin",
  "cache-control": "no-cache",
};

// The sign-in window's own policy, as the Worker's _headers gives it.
const proxyHeaders = { ...headers, "cross-origin-resource-policy": "same-origin" };

async function serveFile(root, relative, extraHeaders) {
  let path = relative.replace(/^\/+/, "");
  if (path === "" || path.endsWith("/")) path += "index.html";
  if (path.split("/").some((part) => part === ".." || part === ".")) {
    return new Response("forbidden", { status: 403, headers: extraHeaders });
  }
  const file = normalize(join(root, path));
  if (!file.startsWith(normalize(root) + sep)) {
    return new Response("forbidden", { status: 403, headers: extraHeaders });
  }
  try {
    const body = await readFile(file);
    return new Response(body, {
      headers: { ...extraHeaders, "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream" },
    });
  } catch {
    return new Response("not found", { status: 404, headers: extraHeaders });
  }
}

let cachedVersion = null;

async function engineVersion() {
  if (cachedVersion && Date.now() - cachedVersion.at < 5 * 60_000) return cachedVersion.upload;
  const res = await fetch(CLIENT_VERSION_URL);
  if (!res.ok) throw new Error(`client-version: HTTP ${res.status}`);
  const upload = (await res.json()).clientVersionUpload ?? "";
  if (!VERSION_RE.test(upload)) throw new Error("unexpected client-version response");
  cachedVersion = { upload, at: Date.now() };
  return upload;
}

async function engineFile(pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice("/blox/engine/".length));
  } catch {
    return new Response("not found", { status: 404, headers });
  }
  if (!ENGINE_PATH.test(relative) || relative.split("/").some((part) => part === "." || part === "..")) {
    return new Response("not found", { status: 404, headers });
  }
  try {
    const upload = await engineVersion();
    const upstream = await fetch(`${ENGINE_CDN}/${upload}-RobloxWebClient/${encodeURI(relative)}`);
    if (!upstream.ok) {
      return new Response("not found", { status: upstream.status === 404 ? 404 : 502, headers });
    }
    const extension = relative.split(".").pop()?.toLowerCase() ?? "";
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        ...headers,
        "content-type": MIME[extension] ?? upstream.headers.get("content-type") ?? "application/octet-stream",
      },
    });
  } catch (error) {
    return new Response(`engine fetch failed: ${error instanceof Error ? error.message : String(error)}`, {
      status: 502,
      headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
    });
  }
}

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(request, server) {
    const url = new URL(request.url);

    if (url.pathname === "/wisp/" || url.pathname.startsWith("/wisp/")) {
      if (server.upgrade(request, { data: {} })) return;
      return new Response("Expected a WebSocket upgrade", { status: 426, headers });
    }

    if (url.pathname.startsWith("/blox/engine/")) return engineFile(url.pathname);
    // The sign-in window and its one-fetch relay. Without these, the local runner
    // only served the launcher and a local sign-in test could not reach Roblox.
    if (url.pathname === "/proxyfetch") return handleProxyFetch(request);
    if (url.pathname.startsWith("/proxy/~/sj/")) {
      const asset = proxyAssetPath(url.pathname, url.origin);
      if (!asset) return new Response("not found", { status: 404, headers: proxyHeaders });
      return serveFile(PROXY_ROOT, asset, proxyHeaders);
    }
    if (url.pathname === "/proxy" || url.pathname.startsWith("/proxy/")) {
      return serveFile(PROXY_ROOT, url.pathname.slice("/proxy".length), proxyHeaders);
    }
    if (!url.pathname.startsWith("/blox/")) return new Response("not found", { status: 404, headers });
    return serveFile(ROOT, url.pathname.slice("/blox/".length), headers);
  },
  websocket: {
    open(ws) {
      let session;
      ws.data.session = (session = new WispSession({
        send(data) {
          try {
            ws.send(data);
          } catch {
            session?.dispose();
          }
        },
        connect(host, port, events) {
          return Bun.connect({
            hostname: host,
            port,
            socket: {
              data(socket, chunk) {
                events.data(new Uint8Array(chunk));
              },
              close() {
                events.end(VOLUNTARY);
              },
              error() {
                events.end(UNEXPECTED);
              },
              connectError() {
                events.end(UNREACHABLE);
              },
            },
          }).then((socket) => ({
            write: (chunk) => socket.write(chunk),
            close() {
              try {
                socket.end();
              } catch {}
            },
          }));
        },
      }));
    },
    message(ws, message) {
      if (typeof message === "string") return;
      ws.data.session?.message(new Uint8Array(message));
    },
    close(ws) {
      ws.data.session?.dispose();
    },
  },
});

console.log(`serving ${ROOT}`);
console.log(`open http://127.0.0.1:${PORT}/blox/ in Chrome or Edge`);
