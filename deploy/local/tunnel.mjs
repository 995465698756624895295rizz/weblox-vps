// Give the local mirror a public HTTPS URL through a Cloudflare quick tunnel.
//
// Why this instead of only the Worker deployment: the Worker relays through
// Cloudflare's own addresses, and Roblox answers a password sign-in from there
// with a CAPTCHA (see README). A quick tunnel keeps the relay here, on this
// machine's ordinary connection, so the page signs in normally while the page and
// the socket arrive over Cloudflare's edge instead of 127.0.0.1.
//
//   bun deploy/local/run.mjs      # the mirror itself, on 127.0.0.1:8791
//   bun deploy/local/tunnel.mjs   # then open the https:// address it prints
//
// The address is unlisted but public: anyone who has it gets a client page and can
// sign in through this machine. Ctrl-C closes it. Quick tunnels are not reserved,
// so every run prints a new address.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.PORT || 8791) || 8791;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const URL_RE = /https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com/i;
const START_TIMEOUT_MS = 45_000;
const REACH_TIMEOUT_MS = 90_000;

const log = (message) => console.log(`\x1b[1;34m[weblox]\x1b[0m ${message}`);
const fail = (message) => {
  console.error(`\x1b[1;31m[weblox]\x1b[0m ${message}`);
  process.exit(1);
};

// A copy beside this repo comes first so the script works without a global
// install; CLOUDFLARED overrides it, and PATH is the fallback.
function findCloudflared() {
  const root = join(import.meta.dir, "..", "..");
  const candidates = [
    process.env.CLOUDFLARED,
    join(root, "bin", "cloudflared.exe"),
    join(root, "bin", "cloudflared"),
    Bun.which("cloudflared"),
  ].filter(Boolean);
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

const binary = findCloudflared();
if (!binary) {
  fail(
    "cloudflared not found. Put it at bin/cloudflared.exe (or bin/cloudflared), "
      + "or set CLOUDFLARED=/path/to/cloudflared. Download:\n"
      + "  https://github.com/cloudflare/cloudflared/releases/latest",
  );
}

// The tunnel is useless if nothing answers behind it, and cloudflared would still
// print an address, so check the mirror first and say which command starts it.
try {
  const probe = await fetch(`${ORIGIN}/blox/`, { signal: AbortSignal.timeout(4000) });
  if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
} catch (error) {
  fail(
    `the mirror is not answering on ${ORIGIN} (${error instanceof Error ? error.message : String(error)}).\n`
      + `Start it first:  bun deploy/local/run.mjs`,
  );
}

// Start cloudflared and resolve once it prints the address it assigned.
// Some networks drop QUIC (UDP 7844); the caller retries once over HTTP/2.
function start(protocol) {
  const args = ["tunnel", "--no-autoupdate", "--url", ORIGIN];
  if (protocol) args.push("--protocol", protocol);
  const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  let output = "";
  let settled = false;
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`no address after ${START_TIMEOUT_MS / 1000}s`));
    }, START_TIMEOUT_MS);

    const scan = (chunk) => {
      output = (output + chunk).slice(-8000);
      const hit = output.match(URL_RE);
      if (!hit || settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(hit[0]);
    };
    child.stdout.on("data", (chunk) => scan(String(chunk)));
    child.stderr.on("data", (chunk) => scan(String(chunk)));

    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`cloudflared exited (${signal ?? code}) before it had an address`));
    });
  });

  return { child, url, tail: () => output.trim().split(/\r?\n/).slice(-6).join("\n") };
}

let tunnel;
try {
  tunnel = start(null);
  const first = await tunnel.url;
  if (new URL(first).origin !== first) throw new Error("unexpected address");
} catch (error) {
  tunnel?.child.kill();
  const reason = error instanceof Error ? error.message : String(error);
  log(`${reason}; retrying over HTTP/2`);
  try {
    tunnel = start("http2");
    await tunnel.url;
  } catch (second) {
    tunnel?.child.kill();
    console.error(tunnel?.tail() ?? "");
    fail(second instanceof Error ? second.message : String(second));
  }
}

const address = new URL(await tunnel.url).origin;
const { child } = tunnel;

console.log(`\x1b[1;34m[weblox]\x1b[0m public URL (open on any device, any network):`);
console.log(`  ${address}/blox/`);
console.log(`  ${address}/blox/?placeId=920587237`);
console.log(
  "\x1b[1;33m[weblox]\x1b[0m unlisted but public: anyone with this address uses this machine as"
    + " the relay. Ctrl-C closes it; the next run prints a new one.",
);

// An address exists before the edge serves it, so report reachability rather
// than letting the first visit fail confusingly.
const deadline = Date.now() + REACH_TIMEOUT_MS;
let reachable = false;
while (Date.now() < deadline) {
  try {
    const hit = await fetch(`${address}/blox/`, { signal: AbortSignal.timeout(8000) });
    if (hit.ok) {
      reachable = true;
      break;
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
log(
  reachable
    ? `reachable: ${address}/blox/ answers 200`
    : `not reachable yet after ${REACH_TIMEOUT_MS / 1000}s — the tunnel is up, but Cloudflare's edge has not answered; try the address again shortly`,
);

// The tunnel is the child's lifetime, not this script's: wait on it so its exit
// code and its errors are the ones reported.
const stop = () => {
  try {
    child.kill();
  } catch {}
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);

const code = await new Promise((resolve) => child.once("exit", (value) => resolve(value ?? 0)));
// A tunnel that dies later is quiet otherwise: cloudflared's own output stops here.
if (code !== 0) console.error(tunnel.tail());
process.exit(code);
