// Runs the built mirror on this machine, with its own Wisp relay.
//
// Why: the deployed Worker relays through Cloudflare, and Roblox answers a
// password sign-in from a datacenter address with a CAPTCHA, which the mirror
// cannot show. Relayed from this machine the same sign-in goes through, so this
// serves the built page plus a Wisp v1 relay on raw TCP sockets.
//
//   ./deploy/workers/build.sh          # once, to produce the page
//   bun deploy/local/run.mjs           # then open the printed URL
//
// Engine files (/blox/engine/*) are fetched from Roblox's CDN the way the Worker
// does, so nothing served by the deployment runs on this origin, which holds the
// session jar. Nothing here is exposed beyond 127.0.0.1.
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";

const ROOT = resolve(process.env.BLOX_ROOT ?? join(import.meta.dir, "../../deploy-artifacts/weblox/public/blox"));
const PORT = Number(process.env.PORT || 8791) || 8791;

// Same limits as the Worker relay: raw TCP, Roblox hosts, port 443 only.
const ALLOWED_HOST = /(^|\.)(roblox\.com|rbxcdn\.com|robloxlabs\.com|arkoselabs\.com|funcaptcha\.com)$/i;
const BUFFER = 128;
const CONNECT = 0x01, DATA = 0x02, CONTINUE = 0x03, CLOSE = 0x04;
const VOLUNTARY = 0x02, UNEXPECTED = 0x03, INVALID = 0x41, UNREACHABLE = 0x42, BLOCKED = 0x48;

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
  ".woff2": "font/woff2",
};

// The engine needs shared memory, which needs these two headers.
const headers = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
  "cross-origin-resource-policy": "cross-origin",
  "cache-control": "no-cache",
};

function packet(type, id, payload) {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id, true);
  out.set(payload, 5);
  return out;
}
function u32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}
const closePacket = (id, reason) => packet(CLOSE, id, new Uint8Array([reason]));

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
      if (server.upgrade(request, { data: { streams: new Map() } })) return;
      return new Response("Expected a WebSocket upgrade", { status: 426, headers });
    }

    if (url.pathname.startsWith("/blox/engine/")) return engineFile(url.pathname);

    if (!url.pathname.startsWith("/blox/")) return new Response("not found", { status: 404, headers });
    let relative = url.pathname.slice("/blox/".length);
    if (relative === "" || relative.endsWith("/")) relative += "index.html";
    if (relative.split("/").some((part) => part === ".." || part === ".")) {
      return new Response("forbidden", { status: 403, headers });
    }
    const file = normalize(join(ROOT, relative));
    if (!file.startsWith(normalize(ROOT) + sep)) return new Response("forbidden", { status: 403, headers });
    try {
      const body = await readFile(file);
      return new Response(body, {
        headers: { ...headers, "content-type": MIME[extname(file)] ?? "application/octet-stream" },
      });
    } catch {
      return new Response("not found", { status: 404, headers });
    }
  },
  websocket: {
    open(ws) {
      // Wisp v1: the server opens with the initial buffer on stream 0.
      ws.send(packet(CONTINUE, 0, u32(BUFFER)));
    },
    async message(ws, message) {
      if (typeof message === "string") return;
      const bytes = new Uint8Array(message);
      if (bytes.length < 5) return;
      const type = bytes[0];
      const id = new DataView(bytes.buffer, bytes.byteOffset + 1, 4).getUint32(0, true);
      const payload = bytes.subarray(5);
      const streams = ws.data.streams;

      if (type === CONNECT) {
        if (payload.length < 4) return ws.send(closePacket(id, INVALID));
        const streamType = payload[0];
        const port = new DataView(payload.buffer, payload.byteOffset + 1, 2).getUint16(0, true);
        const host = new TextDecoder().decode(payload.subarray(3)).toLowerCase();
        if (streamType !== 1) return ws.send(closePacket(id, INVALID));
        if (port !== 443 || !ALLOWED_HOST.test(host)) return ws.send(closePacket(id, BLOCKED));
        if (streams.has(id)) return ws.send(closePacket(id, UNEXPECTED));

        // The client sends its first bytes before this connect resolves, so
        // they are held here and written once the socket exists.
        const stream = { socket: null, pending: [] };
        streams.set(id, stream);
        try {
          stream.socket = await Bun.connect({
            hostname: host,
            port,
            socket: {
              data(socket, chunk) {
                if (streams.get(id) !== stream) return;
                try {
                  ws.send(packet(DATA, id, new Uint8Array(chunk)));
                } catch {}
              },
              close() {
                if (streams.get(id) !== stream) return;
                streams.delete(id);
                try {
                  ws.send(closePacket(id, VOLUNTARY));
                } catch {}
              },
              error() {
                if (streams.get(id) !== stream) return;
                streams.delete(id);
                try {
                  ws.send(closePacket(id, UNEXPECTED));
                } catch {}
              },
              connectError() {
                if (streams.get(id) !== stream) return;
                streams.delete(id);
                try {
                  ws.send(closePacket(id, UNREACHABLE));
                } catch {}
              },
            },
          });
          // A CLOSE can arrive while this connect was pending; drop the socket
          // rather than leave it open for the life of the process.
          if (streams.get(id) !== stream) {
            try {
              stream.socket.end();
            } catch {}
            return;
          }
          for (const chunk of stream.pending) {
            try {
              stream.socket.write(chunk);
            } catch {}
          }
          stream.pending = [];
          ws.send(packet(CONTINUE, id, u32(BUFFER)));
        } catch {
          streams.delete(id);
          ws.send(closePacket(id, UNREACHABLE));
        }
      } else if (type === DATA) {
        const stream = streams.get(id);
        if (!stream) return;
        if (!stream.socket) {
          stream.pending.push(payload.slice());
          return;
        }
        try {
          stream.socket.write(payload);
        } catch {
          streams.delete(id);
          return ws.send(closePacket(id, UNEXPECTED));
        }
        ws.send(packet(CONTINUE, id, u32(BUFFER)));
      } else if (type === CLOSE) {
        const stream = streams.get(id);
        if (!stream) return;
        streams.delete(id);
        try {
          stream.socket?.end();
        } catch {}
      }
    },
    close(ws) {
      for (const stream of ws.data.streams.values()) {
        try {
          stream.socket?.end();
        } catch {}
      }
      ws.data.streams.clear();
    },
  },
});

console.log(`serving ${ROOT}`);
console.log(`open http://127.0.0.1:${PORT}/blox/ in Chrome or Edge`);
