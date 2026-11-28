// Testler için küçük bir Gemini Live sunucusu: RFC 6455 el sıkışması, maskeli istemci çerçevelerini okuma, metin
// çerçevesi gönderme ve gerekçeli kapanış (ör. kota). Bağımlılık yoktur; yalnızca node:http ve node:crypto.

import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";

// Bu sunucu her zaman gerçek Node'da çalışır; web platform testlerinde (`npm run test:web-platform`) node:crypto
// tarayıcı şifreleme katmanıyla değiştirildiği ve o katman sha1 sunmadığı için yükleyici kancasını atlayan yerleşik
// modül kullanılır.
const { createHash } = process.getBuiltinModule("node:crypto");

export interface FakeLiveSocket {
  url: string;
  received: any[];
  send(value: unknown): void;
  close(code: number, reason: string): void;
}

export interface FakeLive {
  url: string;
  /** Her bağlantı için çağrılır; dönen işleyici her istemci mesajında çalışır. */
  connections: FakeLiveSocket[];
  close(): Promise<void>;
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(len));
    return b;
  })()]);
  return Buffer.concat([head, payload]);
}

export async function startFakeLive(onMessage: (sock: FakeLiveSocket, msg: any) => void): Promise<FakeLive> {
  const connections: FakeLiveSocket[] = [];
  const server: Server = createServer((_req, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket: Duplex) => {
    const key = String(req.headers["sec-websocket-key"] ?? "");
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const sock: FakeLiveSocket = {
      url: String(req.url),
      received: [],
      send: (value) => socket.write(frame(0x1, Buffer.from(JSON.stringify(value)))),
      close: (code, reason) => {
        const r = Buffer.from(reason);
        const p = Buffer.alloc(2 + r.length);
        p.writeUInt16BE(code, 0);
        r.copy(p, 2);
        socket.write(frame(0x8, p));
        socket.end();
      },
    };
    connections.push(sock);
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        buf = buf.subarray(off + 4 + len);
        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x1) {
          const msg = JSON.parse(data.toString("utf8"));
          sock.received.push(msg);
          onMessage(sock, msg);
        }
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/live`,
    connections,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
