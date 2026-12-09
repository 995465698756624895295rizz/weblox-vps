// Serve public Roblox CDN assets with fetch() instead of the raw-TLS relay.
//
// A Worker may hold only a handful of simultaneous outbound sockets, so relaying
// a feed of ~30 thumbnails exhausted the pool and every image past the first few
// failed with a 502. fetch() has no such cap, and Roblox's CDN answers it fine
// (that is how /blox/engine/WebClient.js is served). Only public CDN hosts are
// allowed, so this cannot be used as a general proxy.
import { allowedTarget } from "./wisp-core";

const ALLOWED = /(^|\.)rbxcdn\.com$/i;

// cache-control is deliberately not passed through: upstream sends no-cache, which
// would refetch every thumbnail from Roblox on every page load.
const PASS = ["content-type", "content-length", "etag", "last-modified"];

export async function handleCdn(request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  // Only pages on this site may use it: another origin hotlinking these bytes
  // would spend the deployment's request quota on someone else's traffic.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return new Response("cross-site request refused", { status: 403 });
  }

  const raw = new URL(request.url).searchParams.get("url");
  if (!raw) return new Response("missing url", { status: 400 });

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return new Response("bad url", { status: 400 });
  }
  if (!allowedTarget(target, ALLOWED)) {
    return new Response("host not allowed", { status: 403 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(target.toString(), {
      method: request.method,
      // Manual: following a redirect would leave the rbxcdn allowlist, turning this
      // into a proxy for whatever host the redirect named.
      redirect: "manual",
      headers: {
        accept: request.headers.get("accept") ?? "*/*",
        "user-agent": "Roblox/WinInet",
      },
      // A hung CDN socket must not hold the page's request open indefinitely.
      signal: AbortSignal.timeout(30_000),
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
  } catch (error) {
    return new Response(`upstream failed: ${String((error as Error)?.message ?? error)}`, { status: 502 });
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    return new Response("redirect refused", { status: 502 });
  }

  const headers = new Headers();
  for (const name of PASS) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("cache-control", "public, max-age=86400");
  // The page is cross-origin isolated, so an <img> of this response needs CORP.
  headers.set("cross-origin-resource-policy", "cross-origin");

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}
