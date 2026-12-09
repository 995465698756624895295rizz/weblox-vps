// Only a content script on a Weblox page may ask for the cookie. The cookie is
// read from the browser at request time and returned to that frame; the
// extension makes no network requests of its own.
const MIRRORS = new Set([
  "https://weblox-1.weblox-9954.workers.dev",
  "https://weblox-2.weblox-9954.workers.dev",
  "https://weblox-3.weblox-9954.workers.dev",
  "https://weblox-4.weblox-9954.workers.dev",
  "https://995465698756624895295rizz.github.io",
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "roblox-session") return;
  let origin = "";
  try {
    origin = new URL(sender.url || "").origin;
  } catch {
    return;
  }
  if (!MIRRORS.has(origin)) return;
  chrome.cookies.get({ url: "https://www.roblox.com/", name: ".ROBLOSECURITY" }, (cookie) => {
    sendResponse({ cookie: cookie?.value ?? null });
  });
  return true;
});
