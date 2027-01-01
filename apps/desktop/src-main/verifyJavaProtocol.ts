import { Socket } from "node:net";
import {
  isJavaRelease,
  javaProtocol,
  supportsJavaProtocol,
} from "../../../src/minecraft/javaCompatibility.js";

const maxStatusBytes = 128 * 1024;
function encode(value: number) {
  const parts: number[] = [];
  do {
    const n = value & 127;
    value >>>= 7;
    parts.push(value ? n | 128 : n);
  } while (value);
  return Buffer.from(parts);
}
function read(bytes: Buffer, offset: number) {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const b = bytes[offset + i];
    if (b === undefined) return;
    value |= (b & 127) << (7 * i);
    if (!(b & 128)) {
      if (value > maxStatusBytes || (i > 0 && !b)) throw new Error("Invalid status size");
      return { value, next: offset + i + 1 };
    }
  }
  throw new Error("Invalid status header");
}

// A status request only. Never log server descriptions or player records.
// Use only the loopback listener revalidated by the Java session detector.
export function verifyJavaProtocol(port: number, version: string): Promise<boolean> {
  const protocol = javaProtocol(version);
  if (protocol === undefined || !Number.isSafeInteger(port) || port < 1 || port > 65535)
    return Promise.resolve(false);
  const address = Buffer.from("127.0.0.1");
  const handshake = Buffer.concat([
    Buffer.from([0]),
    encode(protocol),
    encode(address.length),
    address,
    Buffer.from([port >> 8, port & 255, 1]),
  ]);
  return new Promise<boolean>((resolve) => {
    const socket = new Socket();
    const stop = (ok: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => stop(false), 2500);
    const packet = Buffer.alloc(maxStatusBytes + 3);
    let used = 0;
    socket.once("error", () => stop(false));
    socket.once("close", () => stop(false));
    socket.on("data", (data: Buffer) => {
      if (data.length + used > packet.length) return stop(false);
      used += data.copy(packet, used);
      try {
        const head = read(packet.subarray(0, used), 0);
        if (!head || used < head.next + head.value) return;
        if (used !== head.next + head.value || packet[head.next] !== 0) return stop(false);
        const len = read(packet.subarray(0, used), head.next + 1);
        if (!len || len.next + len.value !== used) return stop(false);
        const json = new TextDecoder("utf-8", { fatal: true }).decode(
          packet.subarray(len.next, used),
        );
        const record: unknown = JSON.parse(json);
        if (!record || typeof record !== "object" || !("version" in record)) return stop(false);
        const meta = record.version;
        stop(
          !!meta &&
            typeof meta === "object" &&
            "protocol" in meta &&
            (!("name" in meta) ||
              (typeof meta.name === "string" &&
                (!isJavaRelease(meta.name.trim()) || meta.name.trim() === version))) &&
            supportsJavaProtocol(version, meta.protocol),
        );
      } catch {
        stop(false);
      }
    });
    socket.connect({ host: "127.0.0.1", port }, () =>
      socket.write(Buffer.concat([encode(handshake.length), handshake, Buffer.from([1, 0])])),
    );
  });
}
