import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connectOpencode } from "./client.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

/** Records each request's headers; answers JSON, or one SSE event on /event. */
async function listen(seen: IncomingHttpHeaders[]): Promise<string> {
  server = createServer((req, res) => {
    seen.push(req.headers);
    if (req.url?.startsWith("/event")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"type":"server.connected","properties":{}}\n\n');
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ all: [], connected: [], default: {} }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("connectOpencode", () => {
  // Each worker's server has its own password, so every call must carry it (OS-2018).
  it("sends the server password on requests and the event stream", async () => {
    const seen: IncomingHttpHeaders[] = [];
    const client = connectOpencode({ baseUrl: await listen(seen), directory: "/work", password: "pw-sentinel" });

    await client.listProviders();
    const abort = new AbortController();
    for await (const event of await client.subscribeEvents(abort.signal)) {
      expect(event).toMatchObject({ type: "server.connected" });
      break;
    }
    abort.abort();

    const expected = `Basic ${Buffer.from("opencode:pw-sentinel").toString("base64")}`;
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const headers of seen) expect(headers.authorization).toBe(expected);
  });

  // docs/specs/agent-attribution.md: other writers' keys survive, and a build that drops metadata is an error.
  // New test: the password test's server answers one canned body and keeps no session.
  it("merges the session metadata and fails when the server drops it", async () => {
    for (const keepsMetadata of [true, false]) {
      let stored: Record<string, unknown> = { other: 1 };
      server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          if (req.method === "PATCH" && keepsMetadata) stored = JSON.parse(body).metadata;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "ses_1", metadata: stored }));
        });
      });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      const client = connectOpencode({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, directory: "/work", password: "pw" });

      const write = client.setSessionMetadata("ses_1", { convoyThreadContext: "ctx" });

      if (keepsMetadata) {
        await write;
        expect(stored).toEqual({ other: 1, convoyThreadContext: "ctx" });
      } else {
        await expect(write).rejects.toThrow("did not keep the session metadata");
      }
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });
});
