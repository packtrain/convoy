// Apart from test-helpers.ts, which imports vitest: the TUI renderer drivers run outside it.
import { randomBytes } from "node:crypto";
import type { Server } from "node:net";
import { join } from "node:path";

/** A test service's key for `serviceServer`: on Windows, where clients must prove it; undefined elsewhere. */
export const testServiceKey = (): Buffer | undefined => process.platform === "win32" ? randomBytes(32) : undefined;

/** Listens a test `serviceServer` as the service does and returns what clients open: on Windows its pipe's endpoint record. */
export async function listenTestService(server: Server, directory: string, key?: Buffer): Promise<string> {
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\convoy-service-${randomBytes(16).toString("hex")}` : join(directory, "s");
  await new Promise<void>(resolve => server.listen(pipe, resolve));
  if (process.platform !== "win32") return pipe;
  const { writePipeEndpoint } = await import("../commands/service/paths.js");
  writePipeEndpoint(join(directory, "control.json"), { pipe, key: key!.toString("hex") });
  return join(directory, "control.json");
}
