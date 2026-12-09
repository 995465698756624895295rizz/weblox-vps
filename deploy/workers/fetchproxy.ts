// HTTP relay for the sign-in window (/proxy/).
//
// The Wisp relay carries raw TLS over cloudflare:sockets, and a Worker may hold
// only a handful of those sockets at once. Roblox's login page asks for about 240
// resources, so the connections past that cap died during the TLS handshake and
// the login form stayed empty. This route carries one fetch() per resource
// instead: fetch() has no such cap, and the response's cookies come back with it.
//
// It is not a general proxy. The host allowlist is the same one the Wisp relay
// uses, every redirect is checked against it, and only same-origin pages may call it.
import { ALLOWED_HOST, allowedTarget } from "./wisp-core";

const HOP_BY_HOP = /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade)$/i;
// A header name is a token; a value is visible bytes. CR, LF or NUL in a value
// would split the upstream request, and an invalid name makes Headers throw.
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SAFE_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
const DROP_REQUEST = /^(host|content-length|connection|accept-encoding|cf-.*|sec-fetch-.*)$/i;
const MAX_BODY = 8 * 1024 * 1024;
const MAX_HOPS = 6;

function refused(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function b64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function unb64(text: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)));
}

// A header list from the page is a JSON array of [name, value] strings. Return
// null for anything else, or for a name or value that would make Headers.append
// throw or split the upstream request. The caller answers 400, never 500.
export function parseHeaderList(text: string): [string, string][] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unb64(text));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const pairs: [string, string][] = [];
  for (const pair of parsed) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") {
      return null;
    }
    if (!TOKEN.test(pair[0]) || !SAFE_VALUE.test(pair[1])) return null;
    pairs.push([pair[0], pair[1]]);
  }
  return pairs;
}

export async function handleProxyFetch(request: Request): Promise<Response> {
  if (request.method !== "POST") return refused(405, "POST only");
  // Only pages on this site may use it: another origin would turn the route into
  // a proxy for its traffic and spend this deployment's request quota.
  const site = request.headers.get("sec-fetch-site");
  if (site !== "same-origin") {
    return refused(403, "cross-site request refused");
  }

  const raw = new URL(request.url).searchParams.get("url");
  if (!raw) return refused(400, "missing url");
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return refused(400, "bad url");
  }
  // The allowlist is host *and* port: Cloudflare's fetch() reaches Roblox on other
  // TLS ports, and this route must not become a proxy to those services.
  if (!allowedTarget(target, ALLOWED_HOST)) {
    return refused(403, "host not allowed");
  }

  let method = (request.headers.get("x-blox-method") ?? "GET").toUpperCase();
  if (!/^[A-Z]+$/.test(method)) return refused(400, "bad method");
  const headerText = request.headers.get("x-blox-headers");
  let incoming: [string, string][] = [];
  if (headerText) {
    const parsed = parseHeaderList(headerText);
    if (!parsed) return refused(400, "bad headers");
    incoming = parsed;
  }

  let body: ArrayBuffer | null = null;
  if (method !== "GET" && method !== "HEAD") {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY) return refused(413, "body too large");
  }

  // A redirect can set a cookie the next hop needs. The final response carries
  // every Set-Cookie line, so the page's real jar still receives them. The relay's
  // own jar keeps each cookie's domain and path: a redirect to another allowed host
  // must not receive the cookies of the host it left.
  type JarCookie = { name: string; value: string; domain: string; path: string; hostOnly: boolean; expires: number };
  const jar: JarCookie[] = [];
  const remember = (line: string, host: string) => {
    const [pair = "", ...attrs] = line.split(";");
    const at = pair.indexOf("=");
    if (at <= 0) return;
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    const lowerHost = host.toLowerCase();
    let domain = lowerHost;
    let hostOnly = true;
    let path = "/";
    let expires = 0;
    let maxAge: number | null = null;
    for (const attr of attrs) {
      const eq = attr.indexOf("=");
      const key = (eq < 0 ? attr : attr.slice(0, eq)).trim().toLowerCase();
      const val = eq < 0 ? "" : attr.slice(eq + 1).trim();
      if (key === "domain" && val) {
        domain = val.replace(/^\./, "").toLowerCase();
        // A host may only set cookies for itself or a parent domain.
        if (lowerHost !== domain && !lowerHost.endsWith(`.${domain}`)) return;
        hostOnly = false;
      } else if (key === "path" && val.startsWith("/")) {
        path = val;
      } else if (key === "expires") {
        const time = Date.parse(val);
        if (Number.isFinite(time)) expires = time;
      } else if (key === "max-age" && /^-?\d+$/.test(val)) {
        maxAge = Number(val);
      }
    }
    // Max-Age wins over Expires; zero or less deletes the cookie.
    if (maxAge !== null) expires = maxAge <= 0 ? 1 : Date.now() + maxAge * 1000;
    const index = jar.findIndex((c) => c.name === name && c.domain === domain && c.path === path);
    if (expires && expires <= Date.now()) {
      if (index >= 0) jar.splice(index, 1);
      return;
    }
    const cookie = { name, value, domain, path, hostOnly, expires };
    if (index >= 0) jar[index] = cookie;
    else jar.push(cookie);
  };
  const cookieHeader = (host: string, path: string) =>
    jar
      .filter((c) => {
        const domainOk = c.hostOnly ? host === c.domain : host === c.domain || host.endsWith(`.${c.domain}`);
        const pathOk = path === c.path || path.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`);
        const live = c.expires === 0 || c.expires > Date.now();
        return domainOk && pathOk && live;
      })
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  for (const [name, value] of incoming) {
    if (name.toLowerCase() !== "cookie") continue;
    for (const part of value.split(";")) {
      const at = part.indexOf("=");
      if (at > 0) {
        jar.push({
          name: part.slice(0, at).trim(),
          value: part.slice(at + 1).trim(),
          domain: target.hostname.toLowerCase(),
          path: "/",
          hostOnly: true,
          expires: 0,
        });
      }
    }
  }

  const passed = incoming.filter(([name]) => !DROP_REQUEST.test(name));
  const setCookies: string[] = [];
  let current = target;

  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const headers = new Headers();
    for (const [name, value] of passed) {
      try {
        headers.append(name, value);
      } catch {
        return refused(400, "bad headers");
      }
    }
    const cookies = cookieHeader(current.hostname.toLowerCase(), current.pathname);
    if (cookies) headers.set("cookie", cookies);

    let upstream: Response;
    try {
      upstream = await fetch(current.href, { method, headers, body, redirect: "manual" });
    } catch (error) {
      return refused(502, `upstream failed: ${String((error as Error)?.message ?? error)}`);
    }

    for (const line of upstream.headers.getSetCookie?.() ?? []) {
      setCookies.push(line);
      remember(line, current.hostname);
    }

    const location = upstream.headers.get("location");
    if (upstream.status >= 300 && upstream.status < 400 && location) {
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return refused(502, "bad redirect");
      }
      // A redirect must pass the same host *and* port test as the first target.
      if (!allowedTarget(next, ALLOWED_HOST)) {
        return refused(502, "redirect refused");
      }
      if (upstream.status === 303 || ((upstream.status === 301 || upstream.status === 302) && method === "POST")) {
        method = "GET";
        body = null;
      }
      current = next;
      continue;
    }

    const out: [string, string][] = [];
    upstream.headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (HOP_BY_HOP.test(name) || lower === "set-cookie" || lower === "set-cookie2") return;
      // fetch() already undid these, so the bytes below are plain; a copy of either
      // would make the browser decode twice or cut the body short.
      if (lower === "content-encoding" || lower === "content-length") return;
      out.push([name, value]);
    });
    for (const line of setCookies) out.push(["set-cookie", line]);

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-blox-status": String(upstream.status),
        "x-blox-status-text": encodeURIComponent(upstream.statusText),
        "x-blox-headers": b64(JSON.stringify(out)),
      },
    });
  }

  return refused(502, "too many redirects");
}
