// Cloudflare Workers side of the Wisp relay: a WebSocketPair and connect() sockets.
//
// Installed as src/wisp.ts by deploy/workers/patch.mjs; the protocol itself lives
// in wisp-core.ts, which the local runner (deploy/local/run.mjs) also drives.
import { connect } from "cloudflare:sockets";
import {
  UNEXPECTED,
  UNREACHABLE,
  VOLUNTARY,
  WispSession,
  type WispSocket,
  type WispTransport,
} from "./wisp-core";

export function handleWisp(request: Request): Response {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected a WebSocket upgrade", { status: 426 });
  }
  // Only this site's pages may use the relay: another origin would turn it into
  // a free tunnel. A browser always sends Origin; local tools may omit it.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return new Response("origin refused", { status: 403 });
  }
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
  server.accept();

  const transport: WispTransport = {
    send(data) {
      server.send(data);
    },
    connect(host, port, events) {
      const socket = connect({ hostname: host, port }, { secureTransport: "off", allowHalfOpen: false });
      const writer = socket.writable.getWriter();
      void socket.readable
        .pipeTo(new WritableStream({ write: (chunk) => events.data(chunk) }))
        .then(
          () => events.end(VOLUNTARY),
          () => events.end(UNEXPECTED),
        );
      void socket.opened.catch(() => events.end(UNREACHABLE));
      // The CONNECT reply must wait for the socket: a client that gets it early
      // sends TLS into a stream the relay has not opened yet.
      return socket.opened.then(() => ({
        write: (chunk) => writer.write(chunk),
        close: () => {
          try {
            socket.close();
          } catch {}
        },
      }));
    },
  };

  const session = new WispSession(transport);
  server.addEventListener("message", (event) => session.message(event.data as ArrayBuffer | Uint8Array));
  server.addEventListener("close", () => session.dispose());
  server.addEventListener("error", () => session.dispose());
  return new Response(null, { status: 101, webSocket: client });
}
