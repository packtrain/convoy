import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { COMMAND_FILE_WAIT, publishFile } from "../../lib/paths.js";
import { present, verifyPrivateRecord, withRecordLock } from "../service/paths.js";
import { remotesSchema, type Remote } from "./validators.js";

function remotesFile(home: string, create = false) {
  const directory = join(home, ".convoy");
  if (create && !existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
  return join(directory, "remotes.json");
}

/** Saved SSH targets. Only the owner may read or replace this private file. */
export function readRemotes(home = homedir()): Remote[] {
  const file = remotesFile(home);
  // Windows reports no mode bits; access rules are checked instead. Spec: docs/specs/cli-windows.md#linux-ssh-targets
  if (process.platform === "win32") {
    if (!present(file)) return [];
    verifyPrivateRecord(file, home);
  } else {
    if (!existsSync(file)) return [];
    const info = lstatSync(file);
    if (!info.isFile() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw new Error(`Unsafe remote targets file ${file}. It must be private and owned by this account.`);
  }
  return remotesSchema.parse(JSON.parse(readFileSync(file, "utf8"))).remotes;
}

/** Saves the list `change` makes from the current one. */
export function saveRemotes(change: Remote[] | ((saved: Remote[]) => Remote[]), home = homedir()) {
  const file = remotesFile(home, true);
  // The saved copy inherits the folder's rules, so they are checked first, and before the slow check can age what is read.
  if (process.platform === "win32") verifyPrivateRecord(file, home, { fresh: true });
  withRecordLock(file, () => {
    const remotes = typeof change === "function" ? change(readRemotes(home)) : change;
    publishFile(file, JSON.stringify(remotesSchema.parse({ schema: 1, remotes })) + "\n", 0o600, COMMAND_FILE_WAIT);
  });
}

export function readRemote(name: string, home = homedir()): Remote {
  const saved = readRemotes(home), remote = saved.find(value => value.name === name);
  if (!remote) throw new Error(`No saved remote named ${name}. ${saved.length ? `Saved: ${saved.map(value => value.name).join(", ")}.` : "None are saved. Add one with convoy remote add <name> --host <ssh-destination>."}`);
  return remote;
}
