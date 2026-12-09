// The Pages site's one service worker.
//
// GitHub Pages cannot set response headers, so this worker answers *documents*
// with the cross-origin isolation headers the frame needs. Only HTML responses
// are touched: isolation is a document policy, and rebuilding every image, script
// and font response just to add a header they ignore is how an image request ends
// up waiting on this worker. `credentialless` rather than `require-corp`: it does
// not demand a CORP header from third-party subresources, and it replaces the
// mirror's own `require-corp` rather than deferring to it.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function isolate(response) {
  if (!response || response.status === 101) return response;
  const type = response.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("text/html")) return response;
  const headers = new Headers(response.headers);
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-embedder-policy", "credentialless");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

self.addEventListener("fetch", (event) => {
  // The shell itself has to carry COOP/COEP, or nothing inside it can be isolated.
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).then(isolate));
  }
});
