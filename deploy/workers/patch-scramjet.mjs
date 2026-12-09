// Scramjet rewrites a worker's `data:` script into a path on this origin. A worker's
// importScripts request does not pass through the page's service worker, so it reached
// the Worker and got a 404; when the URL is large, Cloudflare answers 414 instead. Keep
// data: and blob: URLs native: the browser loads them without a network request, so the
// length of the script no longer matters.
//
// The same rewrite runs on attribute values. An iframe's `srcdoc` is HTML, not a URL,
// and a frame that has not loaded yet has the origin "null". Both made the URL parse
// throw, and the frame then never loaded. HUMAN's CAPTCHA and Roblox's `chef` proof
// start in frames like these; a frame that never loads leaves the proof unfinished.
//
// Usage: patch-scramjet.mjs <public/proxy/scramjet/scramjet.js>
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: patch-scramjet.mjs <scramjet.js>");
  process.exit(64);
}

let source = readFileSync(file, "utf8");

function replaceOnce(from, to, label) {
  if (source.includes(to)) {
    console.log(`[scramjet] ${label} already applied`);
    return;
  }
  const count = source.split(from).length - 1;
  if (count !== 1) {
    console.error(`[scramjet] expected one ${label} anchor, found ${count} — the bundle changed`);
    process.exit(65);
  }
  source = source.replace(from, to);
  console.log(`[scramjet] ${label} applied`);
}

// A value that is not a URL must not throw before it is handed to the rewriter. The
// guard returns the original value, so a frame's HTML reaches the DOM unchanged when
// it cannot be parsed as a URL.
const urlFrom = "rewriteUrl(e,t){return(0,A.Oy)(e,this.context,this.meta,t)}";
const urlTo =
  "rewriteUrl(e,t){try{let n=(0,g.Qf)(e);if(/^(data|blob):/i.test(n))return n;return(0,A.Oy)(e,this.context,this.meta,t)}catch{return e}}";
replaceOnce(urlFrom, urlTo, "URL guard");

// A new frame has no origin, so `new URL(meta.origin.origin)` threw before the HTML
// was rewritten. Use Scramjet's own fallback for an `about:` base: unrewrite the
// current page URL, which is the page the frame belongs to.
const srcdocFrom =
  '{fn:(e,t,r)=>(0,n.Qs)(e,t,{origin:new s.xP(r.origin.origin),base:new s.xP(r.origin.origin),topFrameName:r.topFrameName,parentFrameName:r.parentFrameName,referrerPolicy:r.referrerPolicy},{loadScripts:!0,inline:!0,source:r.origin.href,apisource:"set HTMLIFrameElement.prototype.srcdoc"}),srcdoc:["iframe"]}';
const srcdocTo =
  '{/*blox-srcdoc*/fn:(e,t,r)=>(0,n.Qs)(e,t,{origin:(()=>{try{return new s.xP(r.origin.origin)}catch{}try{if(/^https?:/.test(r.base&&r.base.href||""))return new s.xP(r.base.href)}catch{}try{const u=self.location.href,p=t.prefix.href;if(u.startsWith(p))return new s.xP(t.interface.codecDecode(u.slice(p.length)))}catch{}return new s.xP(self.location.href)})(),base:(()=>{try{return new s.xP(r.origin.origin)}catch{}try{if(/^https?:/.test(r.base&&r.base.href||""))return new s.xP(r.base.href)}catch{}try{const u=self.location.href,p=t.prefix.href;if(u.startsWith(p))return new s.xP(t.interface.codecDecode(u.slice(p.length)))}catch{}return new s.xP(self.location.href)})(),topFrameName:r.topFrameName,parentFrameName:r.parentFrameName,referrerPolicy:r.referrerPolicy},{loadScripts:!0,inline:!0,source:r.origin.href,apisource:"set HTMLIFrameElement.prototype.srcdoc"}),srcdoc:["iframe"]}';
replaceOnce(srcdocFrom, srcdocTo, "srcdoc guard");

writeFileSync(file, source);
