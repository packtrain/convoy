import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serviceRequest } from "./client.js";

interface Update {
  epoch: string;
  version: string;
  profiles: string[];
  finished?: boolean;
  error?: string;
}

export function saveUpdate(directory: string, update: Update) {
  const file = join(directory, "update.json");
  const temp = file + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(update), { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}

export function readUpdate(directory: string): Update {
  return JSON.parse(readFileSync(join(directory, "update.json"), "utf8"));
}

export async function verifyUpdate(paths: { directory: string; socket: string }, pid?: number) {
  const update = readUpdate(paths.directory);
  const deadline = Date.now() + 60000;
  let error: string | undefined = "Service failed to restart. Run convoy service start -b.";
  while (pid && Date.now() < deadline) {
    await delay(500);
    const status = await serviceRequest(paths.socket, { op: "status" }).catch(() => undefined);
    if (!status) continue;
    if (status.pid !== pid || status.version !== update.version) {
      error = "Unexpected service or CLI version after restart. Check convoy service status.";
      break;
    }
    const missing = update.profiles.filter(name => !status.profiles?.some(p =>
      p.profile === name && p.status === "online" && p.cliVersion === update.version));
    if (!missing.length) { error = undefined; break; }
    error = "Profiles did not reconnect on " + update.version + ": " + missing.join(", ") + ". Check convoy service logs.";
  }
  if (readUpdate(paths.directory).epoch === update.epoch) saveUpdate(paths.directory, { ...update, finished: true, error });
}
