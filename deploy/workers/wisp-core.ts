// Wisp v1 relay, independent of the socket API on either side.
//
// The Workers build (src/wisp.ts, installed from wisp-adapter.ts) and the local
// runner (deploy/local/run.mjs) both drive this class through the transport
// below, so framing, the allowlist and the close reasons have one owner.

// Roblox's current HUMAN Security challenge loads captcha.js and posts sensor
// data to these hosts. They are allowed so the challenge can load and finish;
// the answer is still checked by Roblox, never by this proxy.
export const ALLOWED_HOST =
  /(^|\.)(roblox\.com|rbxcdn\.com|robloxlabs\.com|arkoselabs\.com|funcaptcha\.com|perimeterx\.net|px-cdn\.net|px-cloud\.net|pxchk\.net|px-client\.net|hsprotect\.net)$/i;
// One allowlist for every fetch-based relay: HTTPS, the default port or 443,
// and the host. A redirect hop must pass the same test as the first target.
export function allowedTarget(target: URL, hosts: RegExp): boolean {
  return target.protocol === "https:" && (target.port === "" || target.port === "443") && hosts.test(target.hostname);
};

// A browser page from another origin may not use the relay. A script can omit
// or forge Origin, so this refuses cross-site pages, not scripts.
export function originRefused(requestUrl: string, origin: string | null): boolean {
  return origin !== null && origin !== new URL(requestUrl).origin;
};

export const BUFFER = 128;
export const MAX_STREAMS = 256;

export const CONNECT = 0x01;
export const DATA = 0x02;
export const CONTINUE = 0x03;
export const CLOSE = 0x04;

export const VOLUNTARY = 0x02;
export const UNEXPECTED = 0x03;
export const INVALID = 0x41;
export const UNREACHABLE = 0x42;
export const BLOCKED = 0x48;

export interface WispSocket {
  write(chunk: Uint8Array): void | Promise<void>;
  close(): void;
}

export interface SocketEvents {
  data(chunk: Uint8Array): void;
  end(reason: number): void;
}

export interface WispTransport {
  send(packet: Uint8Array): void;
  connect(host: string, port: number, events: SocketEvents): WispSocket | Promise<WispSocket>;
}

type Stream = {
  socket: WispSocket | null;
  pending: Uint8Array[];
  chain: Promise<void>;
};

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

function packet(type: number, id: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id, true);
  out.set(payload, 5);
  return out;
}

export class WispSession {
  private streams = new Map<number, Stream>();
  private disposed = false;

  constructor(private transport: WispTransport) {
    // v1 opens with the initial buffer on stream 0; there is no other handshake.
    this.send(CONTINUE, 0, u32(BUFFER));
  }

  message(data: ArrayBuffer | Uint8Array): void {
    if (this.disposed) return;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length < 5) return;
    const type = bytes[0]!;
    const id = new DataView(bytes.buffer, bytes.byteOffset + 1, 4).getUint32(0, true);
    const payload = bytes.subarray(5);

    if (type === CONNECT) {
      if (payload.length < 4) return this.sendClose(id, INVALID);
      const streamType = payload[0]!;
      const port = new DataView(payload.buffer, payload.byteOffset + 1, 2).getUint16(0, true);
      const host = new TextDecoder().decode(payload.subarray(3)).toLowerCase();
      if (streamType !== 1) return this.sendClose(id, INVALID); // TCP only
      if (port !== 443 || !ALLOWED_HOST.test(host)) return this.sendClose(id, BLOCKED);
      if (this.streams.has(id) || this.streams.size >= MAX_STREAMS) return this.sendClose(id, UNEXPECTED);
      this.open(id, host, port);
    } else if (type === DATA) {
      const stream = this.streams.get(id);
      if (!stream) return;
      const chunk = payload.slice();
      // The client may send before the socket exists; write those in order later.
      if (stream.socket) this.write(id, stream, chunk);
      else stream.pending.push(chunk);
    } else if (type === CLOSE) {
      const stream = this.streams.get(id);
      if (!stream) return;
      this.streams.delete(id);
      this.closeSocket(stream.socket);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const stream of this.streams.values()) this.closeSocket(stream.socket);
    this.streams.clear();
  }

  private open(id: number, host: string, port: number): void {
    const stream: Stream = { socket: null, pending: [], chain: Promise.resolve() };
    this.streams.set(id, stream);
    let connecting: WispSocket | Promise<WispSocket>;
    try {
      connecting = this.transport.connect(host, port, {
        data: (chunk) => {
          if (this.streams.get(id) !== stream) return;
          this.send(DATA, id, chunk);
        },
        end: (reason) => this.end(id, stream, reason),
      });
    } catch {
      this.streams.delete(id);
      return this.sendClose(id, UNREACHABLE);
    }
    Promise.resolve(connecting).then(
      (socket) => {
        // A CLOSE can land while the socket is still opening; do not leak it.
        if (this.streams.get(id) !== stream) return this.closeSocket(socket);
        stream.socket = socket;
        // Wisp v1: the client waits for this CONNECT reply before it sends TLS. Without
        // it the client stays silent, the server closes, and every stream ends at once.
        const hostBytes = new TextEncoder().encode(host);
        const payload = new Uint8Array(1 + 2 + hostBytes.length);
        payload[0] = 1;
        new DataView(payload.buffer).setUint16(1, port, true);
        payload.set(hostBytes, 3);
        this.send(CONNECT, id, payload);
        for (const chunk of stream.pending) this.write(id, stream, chunk);
        stream.pending = [];
      },
      () => this.end(id, stream, UNREACHABLE),
    );
  }

  private write(id: number, stream: Stream, chunk: Uint8Array): void {
    stream.chain = stream.chain
      .then(async () => {
        if (!stream.socket || this.streams.get(id) !== stream) return;
        await stream.socket.write(chunk);
        this.send(CONTINUE, id, u32(BUFFER));
      })
      .catch(() => this.end(id, stream, UNEXPECTED));
  }

  private end(id: number, stream: Stream, reason: number): void {
    if (this.streams.get(id) !== stream) return;
    this.streams.delete(id);
    this.sendClose(id, reason);
    this.closeSocket(stream.socket);
  }

  private closeSocket(socket: WispSocket | null): void {
    try {
      socket?.close();
    } catch {}
  }

  private sendClose(id: number, reason: number): void {
    this.send(CLOSE, id, new Uint8Array([reason]));
  }

  private send(type: number, id: number, payload: Uint8Array): void {
    if (this.disposed) return;
    try {
      this.transport.send(packet(type, id, payload));
    } catch {
      // The peer is gone; closing the session frees every stream and all timers.
      this.dispose();
    }
  }
}
