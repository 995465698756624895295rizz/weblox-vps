// Scramjet rewrites a worker's `data:` script into a path on this origin. A worker's
// importScripts request does not pass through the page's service worker, so it reached
// the Worker and got a 404; when the URL is large, Cloudflare answers 414 instead. Keep
// data: and blob: URLs native: the browser loads them without a network request, so the
// length of the script no longer matters.
//
// Usage: patch-scramjet.mjs <public/proxy/scramjet/scramjet.js>
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: patch-scramjet.mjs <scramjet.js>");
  process.exit(64);
}

const source = readFileSync(file, "utf8");
const from = "rewriteUrl(e,t){return(0,A.Oy)(e,this.context,this.meta,t)}";
// An iframe's `srcdoc` is HTML, not a URL. Scramjet's setter passes it through this
// rewrite, and `new URL(html)` throws, so the iframe never loads. HUMAN's CAPTCHA
// sets such a frame; keep the original value when it cannot be parsed as a URL.
const to = "rewriteUrl(e,t){let n=(0,g.Qf)(e);if(/^(data|blob):/i.test(n))return n;try{return(0,A.Oy)(e,this.context,this.meta,t)}catch{return e}}";

if (source.includes(to)) {
  console.log("[scramjet] rewrite guard already applied");
  process.exit(0);
}

const count = source.split(from).length - 1;
if (count !== 1) {
  console.error(`[scramjet] expected one rewriteUrl anchor, found ${count} — the bundle changed`);
  process.exit(65);
}

writeFileSync(file, source.replace(from, to));
console.log("[scramjet] data: and blob: URLs stay native");
