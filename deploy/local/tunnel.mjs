// Give the local mirror a public HTTPS URL through a Cloudflare quick tunnel.
//
// Why: the Worker deployment relays through Cloudflare's own addresses and Roblox
// answers a password sign-in from them with a CAPTCHA. A quick tunnel keeps the
// relay here, on this machine's ordinary connection, so the page signs in normally
// while it and its socket arrive over Cloudflare's edge instead of 127.0.0.1.
//
//   bun deploy/local/run.mjs      # the mirror itself, on 127.0.0.1:8791
//   bun deploy/local/tunnel.mjs   # then open the https:// address it prints
//
// The address lives only as long as this process and the mirror do, and it is
// unlisted rather than private: anyone who has it gets a client page and signs in
// through this machine.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PORT } from "./port.mjs";

const ORIGIN = `http://127.0.0.1:${PORT}`;
const URL_RE = /https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com/i;
const START_TIMEOUT_MS = 45_000;
const REACH_TIMEOUT_MS = 90_000;
// Cloudflare rate-limits quick tunnel creation from one address with this.
const QUOTA_RE = /429|Tunnelstore request failed/i;
// The only kind of failure a different transport can fix. Matched against error
// lines alone: a start that works still names QUIC and the edge on every INFO line.
const DIAL_RE = /failed to dial|unable to establish connection/i;

const log = (message) => console.log(`\x1b[1;34m[weblox]\x1b[0m ${message}`);
const fail = (message) => {
  console.error(`\x1b[1;31m[weblox]\x1b[0m ${message}`);
  process.exit(1);
};

// $CLOUDFLARED wins, then a copy beside this repo so it needs no global install,
// then PATH. An override that names nothing is a mistake worth stopping on:
// falling through to another binary would hide it.
function findCloudflared() {
  const root = join(import.meta.dir, "..", "..");
  if (process.env.CLOUDFLARED) {
    if (!existsSync(process.env.CLOUDFLARED)) {
      fail(`CLOUDFLARED is set to ${process.env.CLOUDFLARED}, which does not exist`);
    }
    return process.env.CLOUDFLARED;
  }
  for (const candidate of [
    join(root, "bin", "cloudflared.exe"),
    join(root, "bin", "cloudflared"),
    Bun.which("cloudflared"),
  ]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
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

// cloudflared would print an address even with nothing behind it, so check the
// mirror first and name the command that starts it.
try {
  const probe = await fetch(`${ORIGIN}/blox/`, { signal: AbortSignal.timeout(4000) });
  if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
} catch (error) {
  fail(
    `the mirror is not answering on ${ORIGIN} (${error instanceof Error ? error.message : String(error)}).\n`
      + "Start it first:  bun deploy/local/run.mjs",
  );
}

// Start cloudflared and expose the address it assigns, the exit that ends it, and
// its recent output for whichever error needs explaining.
function start(protocol) {
  const args = ["tunnel", "--no-autoupdate", "--url", ORIGIN];
  if (protocol) args.push("--protocol", protocol);
  const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  let output = "";
  const lines = () => output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const tail = () => lines().slice(-8).join("\n");
  // Only cloudflared's error lines say a transport failed.
  const errors = () => lines().filter((line) => /\bERR\b|error=|fatal/i.test(line)).join("\n");
  // Registered here, not by the caller: the edge is polled below for up to 90 s and
  // an exit that happens in that window must still be observable afterwards.
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code ?? 0)));

  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no address after ${START_TIMEOUT_MS / 1000}s`)),
      START_TIMEOUT_MS,
    );
    // A binary that exists but cannot run prints nothing at all: without this the
    // only report would be that 45 s timeout.
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`could not run ${binary}: ${error.message}`));
    });
    const scan = (chunk) => {
      output = (output + chunk).slice(-8000);
      const hit = output.match(URL_RE);
      if (!hit) return;
      clearTimeout(timer);
      resolve(hit[0]);
    };
    child.stdout.on("data", (chunk) => scan(String(chunk)));
    child.stderr.on("data", (chunk) => scan(String(chunk)));
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`cloudflared exited (${signal ?? code}) before it had an address`));
    });
  });

  return { child, url, exited, tail, errors };
}

// A rate-limit refusal is not something another protocol fixes: cloudflared answers
// 429 when quick tunnels were requested too often from one address, which leaves no
// address to retry with.
async function open() {
  let attempt = start(null);
  try {
    return { ...attempt, address: await attempt.url };
  } catch (error) {
    attempt.child.kill();
    const problems = attempt.errors();
    // A rate limit is printed as an ordinary line, not an error= one, so this reads
    // the whole tail; the dial test below must not, or INFO lines would match it.
    if (QUOTA_RE.test(attempt.tail())) {
      console.error(attempt.tail());
      fail(
        "Cloudflare rate-limited quick tunnel creation (HTTP 429). It clears in a minute or two;"
          + " repeatedly restarting this script is what causes it.",
      );
    }
    if (!DIAL_RE.test(problems)) {
      console.error(attempt.tail());
      fail(error instanceof Error ? error.message : String(error));
    }
    log(`${error instanceof Error ? error.message : String(error)}; QUIC is blocked here, retrying over HTTP/2`);
  }

  attempt = start("http2");
  try {
    return { ...attempt, address: await attempt.url };
  } catch (error) {
    attempt.child.kill();
    console.error(attempt.tail());
    fail(error instanceof Error ? error.message : String(error));
  }
}

const { child, address: assigned, exited, tail } = await open();
const address = new URL(assigned).origin;

log("public URL (open on any device, any network):");
console.log(`  ${address}/blox/`);
console.log(`  ${address}/blox/?placeId=<id>   # straight into an experience`);
console.log(
  "\x1b[1;33m[weblox]\x1b[0m unlisted but public, and only while this runs: anyone with the address"
    + " uses this machine as the relay. Ctrl-C closes it; the next run prints a new one.",
);

// An address exists before the edge serves it, so report reachability instead of
// letting the first visit fail confusingly.
const deadline = Date.now() + REACH_TIMEOUT_MS;
let reachable = false;
while (Date.now() < deadline && child.exitCode === null) {
  try {
    const hit = await fetch(`${address}/blox/`, { signal: AbortSignal.timeout(8000) });
    if (hit.ok) {
      reachable = true;
      break;
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
if (reachable) log(`reachable: ${address}/blox/ answers 200`);
else if (child.exitCode === null) {
  log(
    `not reachable after ${REACH_TIMEOUT_MS / 1000}s — the tunnel is up but Cloudflare's edge has`
      + " not answered yet; try the address again shortly",
  );
}

let stopping = false;
const stop = () => {
  stopping = true;
  child.kill();
};
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, stop);

const code = await exited;
// cloudflared's own output stops with it, so a later death is silent otherwise; a
// Ctrl-C here is the shutdown that was asked for, not a failure to report.
if (code !== 0 && !stopping) console.error(tail());
process.exit(stopping ? 0 : code);
