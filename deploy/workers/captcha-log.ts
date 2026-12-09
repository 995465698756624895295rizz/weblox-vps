// What the sign-in window sends to Roblox's CAPTCHA check, and what comes back.
//
// Roblox wraps a HUMAN Security "press and hold" check in a "chef" challenge. The bar
// can fill and the page still says "try again", because Roblox and HUMAN decide the
// answer, not this browser. Until this log existed, the decision was invisible: the
// worker saw only a status code, and the page only saw the vendor's message.
//
// This module records the challenge traffic in the sign-in window and shows it in a
// small panel with a Copy button. It never records cookies. The panel appears on the
// challenge hand-off (`challenge/v1/continue`) or when a challenge is visible here, so
// a page that never asks for a challenge stays clean. On this origin Roblox can start
// one on load, so the panel can open on a plain sign-in page.

const HOST = /(^|\.)(px-cloud\.net|pxchk\.net|px-client\.net|hsprotect\.net|arkoselabs\.com|funcaptcha\.com)$/i;
const CAPTCHA_CDN = /(^|\.)px-cdn\.net$/i;
const HANDOFF = /challenge\/v1\/continue/i;
const VERDICT = new RegExp(`(${HANDOFF.source}|\\/v2\\/login|api\\/v2\\/collector)`, "i");
const NAMED_TYPE = /"challengeType"\s*:\s*"[^"]+"/;
const CHALLENGE_PAGE = /captcha|challenge/i;
const LIMIT = 30;

// Every request worth a line: the collector, a challenge answer, the login call, and
// the challenge's own page loads. Script loads from px-cdn are not worth a line.
export function captchaTraffic(url: URL): boolean {
  // HUMAN's sensor client, its iframe transport and its beacons say nothing about the
  // decision; they would only push the useful lines out of the panel.
  if (/^\/(ns|index\.js|b\/s)$/.test(url.pathname)) return false;
  if (/\/PXbf8PROpW\/main\.min\.js$/.test(url.pathname)) return false;
  if (HOST.test(url.hostname)) return true;
  if (CAPTCHA_CDN.test(url.hostname)) return CHALLENGE_PAGE.test(url.pathname);
  return VERDICT.test(url.pathname);
}

// The calls whose body says what the check decided. Only these are read: a script load
// must reach the page without waiting for a copy.
export function captchaVerdict(url: URL): boolean {
  return VERDICT.test(url.pathname);
}

// HUMAN's collector sends one long form field of sensor data. Its bytes say nothing
// readable, so the panel keeps the size instead of a screenful of base64.
function trimBody(text: string): string {
  if (/^payload=/.test(text)) return `payload=(${text.length} chars)`;
  return text;
}

const lines: string[] = [];

function oneLine(text: string, max = 300): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

// The login call carries the password. This panel is meant to be copied into a bug
// report, so the secret never reaches it, even in part.
function redact(text: string): string {
  return text
    // A JSON string can hold escaped quotes; match the whole escaped value, not
    // up to the first quote, or the rest of the password would reach the panel.
    .replace(/("password"\s*:\s*")(?:\\.|[^"\\])*(")/gi, "$1[redacted]$2")
    .replace(/(password=)[^&\s]*/gi, "$1[redacted]")
    // `cvalue` is the username, email or phone the person typed. This panel is
    // copied into bug reports, so it must not carry an account name either.
    .replace(/("cvalue"\s*:\s*")(?:\\.|[^"\\])*(")/gi, "$1[redacted]$2")
    .replace(/(cvalue=)[^&\s]*/gi, "$1[redacted]")
}

// The answer is in the request body. Read it here, before the body is handed to fetch:
// a stream cannot be read twice, and a string or an ArrayBuffer is safe to inspect.
export function answerPreview(body: BodyInit | null): string {
  try {
    if (typeof body === "string") return redact(trimBody(body));
    if (body instanceof ArrayBuffer) return redact(trimBody(new TextDecoder().decode(body)));
    if (ArrayBuffer.isView(body)) {
      return redact(trimBody(new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))));
    }
  } catch {}
  return "";
}

// The decision comes back in the response body. The caller tees the stream and hands
// this function the copy, so the page still receives every byte.
export async function readPreview(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < 2_000) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // A stream that fails here was not going to say anything useful.
  }
  reader.cancel().catch(() => {});
  return redact(text);
}

let panel: HTMLElement | null = null;

function challengeOnScreen(): boolean {
  const look = (doc: Document | null): boolean => {
    if (!doc) return false;
    if (
      doc.querySelector(
        "iframe[src*='px-cdn'], iframe[src*='px-cloud'], iframe[src*='px-'], iframe[src*='hsprotect'], " +
          "iframe[src*='arkose'], iframe[src*='captcha'], iframe[src*='challenge'], " +
          "iframe[id*='captcha'], iframe[class*='captcha']",
      )
    ) {
      return true;
    }
    // Some builds draw the check inside the page rather than in a frame. The hold's
    // own words are the signal then.
    const text = doc.body?.innerText?.slice(0, 4_000) ?? "";
    return /press\s*(&|and)\s*hold|before we continue|confirm you are a human/i.test(text);
  };
  if (look(document)) return true;
  const frame = document.getElementById("browser");
  if (frame instanceof HTMLIFrameElement) {
    try {
      if (look(frame.contentDocument)) return true;
    } catch {
      // A frame from another origin cannot be read; nothing to add.
    }
  }
  return false;
}

function showPanel(): void {
  if (!document.body) return;
  if (panel) {
    paint();
    return;
  }
  panel = document.createElement("section");
  panel.id = "captcha-log";
  panel.style.cssText =
    "position:fixed;left:12px;bottom:12px;z-index:2147483647;max-width:min(660px,92vw);" +
    "max-height:38vh;overflow:auto;background:#0e1116;color:#e8e8e8;border:1px solid #3a4050;" +
    "border-radius:8px;padding:10px 12px;font:12px/1.45 ui-monospace,Consolas,monospace;" +
    "box-shadow:0 10px 28px rgba(0,0,0,.4)";
  const head = document.createElement("div");
  head.style.cssText = "display:flex;gap:8px;align-items:center;justify-content:space-between;margin-bottom:6px";
  const title = document.createElement("strong");
  title.textContent = "CAPTCHA answer";
  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:6px";
  const button = (label: string, run: () => void) => {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.style.cssText =
      "font:inherit;padding:2px 8px;border-radius:5px;border:1px solid #4a5264;background:#1b202a;" +
      "color:#e8e8e8;cursor:pointer";
    control.addEventListener("click", run);
    return control;
  };
  const copy = button("Copy", () => {
    const text = lines.join("\n\n");
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1200);
    }
  });
  const close = button("Close", () => {
    panel?.remove();
    panel = null;
  });
  actions.append(copy, close);
  head.append(title, actions);
  const pre = document.createElement("pre");
  pre.style.cssText = "margin:0;white-space:pre-wrap;word-break:break-word";
  panel.append(head, pre);
  document.body.append(panel);
  paint();
}

function paint(): void {
  if (!panel) return;
  const pre = panel.querySelector("pre");
  if (pre) pre.textContent = lines.join("\n\n");
  // Newest line is at the bottom; show it without a scroll hunt.
  panel.scrollTop = panel.scrollHeight;
}

// One line for one request. `sent` is the request body preview and `answer` the reply
// body preview; either may be empty when the body is binary or was not read. `headers`
// carries Roblox's rblx-challenge-* headers, which name the check it wants.
export function noteCaptcha(
  method: string,
  target: string,
  status: number,
  sent: string,
  answer: string,
  headers: [string, string][] = [],
): void {
  const row = [`${method} ${redact(target).replace(/^https:\/\//, "")} -> ${status}`];
  const flags = headers
    .filter(([name]) => /^rblx-challenge-(type|id)$/i.test(name))
    .map(([name, value]) => `${name.toLowerCase()}: ${value}`);
  if (flags.length) row.push(`  ${flags.join("  ")}`);
  if (sent) row.push(`  sent ${oneLine(sent)}`);
  if (answer) row.push(`  got ${oneLine(answer)}`);
  lines.push(row.join("\n"));
  if (lines.length > LIMIT) lines.shift();
  console.log("[captcha]", row.join(" "));
  // A challenge exists when Roblox names one, answers with one, or the page asks the
  // challenge endpoint to continue. A collector line on its own is background noise
  // and does not open the panel. The check can run in a nested frame this script does
  // not watch, so the traffic is the reliable signal.
  const named = NAMED_TYPE.test(answer) || NAMED_TYPE.test(sent);
  const wanted = HANDOFF.test(target) || named || flags.some((line) => /^rblx-challenge-type/i.test(line));
  if (wanted || challengeOnScreen()) showPanel();
  else paint();
}

// A challenge can open after its first request, so watch for it instead of waiting for
// the next line. One check a second is cheap and works inside the proxied frame too.
export function armCaptchaLog(): void {
  setInterval(() => {
    if (challengeOnScreen()) {
      showPanel();
      paint();
    }
  }, 1_000);
}
