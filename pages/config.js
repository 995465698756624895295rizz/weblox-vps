// What the GitHub Pages shell embeds, and the relay it sends traffic through.
//
// The page itself is static, so the proxy has no server of its own: Scramjet's
// service worker rewrites the site and its transport reaches the network through a
// Wisp relay over a WebSocket. Point `wisp` at any Wisp-compatible server.
//
// The mirror's own /wisp/ cannot carry this: it is served by the same Worker as the
// page, and Cloudflare refuses a Worker's socket to its own zone. So the default is
// Mercury Workshop's public demo relay, which reaches the mirror from the outside.
//
//   wss://wisp.mercurywork.shop/     public demo, 500 kB/s per IP, shared
//   wss://your-relay.example/wisp/   your own wisp-js (or any Wisp server)
window.WEBLOX_PROXY = {
  target: "https://weblox-1.weblox-9954.workers.dev/blox/",
  wisp: "wss://wisp.mercurywork.shop/",
};
