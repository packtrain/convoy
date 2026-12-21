import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { ServiceEndpointError } from "./errors.js";

/** Bounded NDJSON framing shared by the socket client, server and stdio bridge. */
export function frameParser(limit: number, receive: (value: unknown) => void, fail: () => void) {
  let pending = Buffer.alloc(0);
  let failed = false;
  const parse = (chunk: Buffer) => {
    if (failed) return;
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      const piece = chunk.subarray(offset, end);
      if (pending.length + piece.length > limit) { failed = true; fail(); return; }
      pending = Buffer.concat([pending, piece]);
      if (newline < 0) return;
      try { const value: unknown = JSON.parse(pending.toString("utf8")); pending = Buffer.alloc(0); receive(value); }
      catch { failed = true; fail(); return; }
      offset = newline + 1;
    }
  };
  return Object.assign(parse, { end() {
    if (!failed && pending.length) { failed = true; fail(); }
  } });
}

/**
 * Windows pipe handshake: each end proves it holds the endpoint record's key before any service frame, so neither
 * talks to an account that only knows the pipe's name. Resolves the bytes read past it. Spec: docs/specs/cli-windows.md#service-control
 */
export function pipeHandshake(socket: Socket, key: Buffer, side: "client" | "server", signal?: AbortSignal): Promise<Buffer> {
  const own = randomBytes(32).toString("hex");
  const proof = (role: string, client: string, server: string) =>
    createHmac("sha256", key).update(`convoy-pipe-v1\n${role}\n${client}\n${server}`).digest();
  const valid = (value: unknown, expected: Buffer) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value) && timingSafeEqual(Buffer.from(value, "hex"), expected);
  const nonce = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0), peer: string | undefined, settled = false;
    const done = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener("abort", aborted);
      socket.off("data", data); socket.off("close", closed); socket.off("error", closed);
      if (error) { socket.destroy(); reject(error); } else resolve(buffer);
    };
    const closed = () => done(new Error("Service pipe closed during authentication."));
    const aborted = () => done(new Error("Service client detached."));
    const refuse = () => done(side === "client"
      ? new ServiceEndpointError("The service pipe failed authentication, so nothing was sent to it. Another account may hold its name; restart the service with convoy service start -b.")
      : new Error("Client failed pipe authentication."));
    const timer = setTimeout(refuse, 10000);
    const receive = (message: { nonce?: unknown; proof?: unknown }) => {
      if (side === "client") {
        if (!nonce(message.nonce) || !valid(message.proof, proof("server", own, message.nonce))) return refuse();
        socket.write(JSON.stringify({ proof: proof("client", own, message.nonce).toString("hex") }) + "\n");
        return done();
      }
      if (peer === undefined) {
        if (!nonce(message.nonce)) return refuse();
        peer = message.nonce;
        socket.write(JSON.stringify({ nonce: own, proof: proof("server", peer, own).toString("hex") }) + "\n");
        return;
      }
      return valid(message.proof, proof("client", peer, own)) ? done() : refuse();
    };
    const data = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let newline = buffer.indexOf(10); newline >= 0 && !settled; newline = buffer.indexOf(10)) {
        // Per line, so the bound doesn't depend on how the bytes were chunked.
        if (newline > 512) return refuse();
        let message: unknown;
        try { message = JSON.parse(buffer.subarray(0, newline).toString("utf8")); } catch { return refuse(); }
        buffer = buffer.subarray(newline + 1);
        if (typeof message !== "object" || !message) return refuse();
        receive(message);
      }
      if (!settled && buffer.length > 512) refuse();
    };
    if (signal?.aborted) return aborted();
    signal?.addEventListener("abort", aborted, { once: true });
    socket.on("data", data); socket.once("close", closed); socket.once("error", closed);
    if (side === "client") socket.write(JSON.stringify({ nonce: own }) + "\n");
  });
}
