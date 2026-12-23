import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { CredentialStore } from "./store.js";
import { tsxImport } from "../../../__tests__/test-helpers.js";
const windows = process.platform === "win32";
const dirs: string[] = [];
// Under the test profile: on Windows the store must sit under HOME (OS-2784).
function fixture() {
  const dir = mkdtempSync(join(homedir(), "convoy-keys-"));
  dirs.push(dir);
  return { dir, store: new CredentialStore(dir) };
}
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
describe("managed credential store", () => {
  // POSIX mode bits, which Windows doesn't report; its ACL rules are checked below and in paths-windows.test.ts.
  it.skipIf(windows)("rejects an unsafe writable ancestor", () => {
    const { dir } = fixture();
    const parent = join(dir, "unsafe");
    mkdirSync(parent, { mode: 0o777 });
    chmodSync(parent, 0o777);
    const store = new CredentialStore(join(parent, "private"));
    expect(() => store.mutate(() => {})).toThrow(`Unsafe credential directory: ${parent} is writable by group or others. Run chmod go-w ${parent}.`);
  });
  it.skipIf(windows)("names the chmod for a readable config folder, as on a laptop (OS-2248)", () => {
    const { dir } = fixture();
    chmodSync(dir, 0o755);
    expect(() => new CredentialStore(dir).mutate(() => {})).toThrow(`Credential directory must be owner-only (0700). Run chmod 700 ${dir}.`);
  });
  it("names a symlinked ancestor", () => {
    const { dir } = fixture();
    const link = join(dir, "link");
    mkdirSync(join(dir, "real"));
    // A junction on Windows, which a standard user can make without Developer Mode.
    symlinkSync(join(dir, "real"), link, "junction");
    expect(() => new CredentialStore(join(link, "private")).mutate(() => {})).toThrow(windows
      ? `Service state requires canonical, private control-account directories under HOME. ${link}`
      : `Unsafe credential directory: ${link} is not a plain directory (a symlink?).`);
  });
  it("fails closed if an opted-in credential store disappears", () => {
    const { store } = fixture();
    store.mutate((data) => {
      data.bindings["a".repeat(64)] = { mode: "disabled" };
    });
    rmSync(store.file);
    expect(() => store.read()).toThrow("Cannot read managed credentials");
  });
  it("keeps revisions and identity bindings atomic and private", () => {
    const { dir, store } = fixture();
    store.mutate((s) => {
      s.entries.work = { id: "id", enabled: true, current: 1, revisions: [{ revision: 1, secret: "sentinel", createdAt: 1 }] };
      s.bindings["a".repeat(64)] = { mode: "managed", name: "work" };
    });
    expect(store.read().generation).toBe(1);
    expect(store.read().entries.work?.revisions[0]?.secret).toBe("sentinel");
    // Windows reports no mode bits; its rules are checked on read (paths-windows.test.ts).
    if (!windows) expect(statSync(join(dir, "credentials-v1.json")).mode & 0o777).toBe(0o600);
  });
  it("retains valid content if a mutation fails", () => {
    const { dir, store } = fixture();
    store.mutate(() => {});
    const before = readFileSync(join(dir, "credentials-v1.json"), "utf8");
    expect(() =>
      store.mutate((s) => {
        s.generation = -10;
      })
    ).toThrow();
    expect(readFileSync(join(dir, "credentials-v1.json"), "utf8")).toBe(before);
  });
  it("rejects unknown schemas and symlinks without leaking contents", () => {
    const { dir, store } = fixture();
    const file = join(dir, "credentials-v1.json");
    writeFileSync(file, '{"version":99,"secret":"never-print"}', { mode: 0o600 });
    expect(() => store.read()).toThrow("Cannot read managed credentials");
    rmSync(file);
    // A file symlink needs Developer Mode on Windows; the hard link below needs nothing.
    if (!windows) {
      symlinkSync(join(dir, "target"), file);
      expect(() => store.read()).toThrow();
      rmSync(file);
    }
    // CR1 #7: a valid store, so only the link check refuses it.
    store.mutate((s) => { s.entries.work = { id: "id", enabled: true, current: 1, revisions: [{ revision: 1, secret: "never-print", createdAt: 1 }] }; });
    linkSync(file, join(dir, "copy"));
    expect(() => store.read()).toThrow(expect.objectContaining({ message: expect.not.stringContaining("never-print") }));
  });
  // OS-2784: the folder is checked before a key, lock or marker goes into it.
  it.runIf(windows)("refuses a store folder that grants another account access before writing anything", () => {
    const { dir, store } = fixture();
    expect(spawnSync("icacls", [dir, "/grant", "*S-1-5-32-545:(OI)(CI)(R)"]).status).toBe(0);
    expect(() => store.mutate(() => {})).toThrow(`${dir} grants access to Users (S-1-5-32-545)`);
    expect(readdirSync(dir)).toEqual([]);
  });
  // OS-2784: real processes, so the lock is what keeps each update.
  it("keeps every update from concurrent writer processes", async () => {
    const { store } = fixture();
    const writer = (name: string) => `import { CredentialStore } from ${JSON.stringify(new URL("./store.ts", import.meta.url).href)};
const store = new CredentialStore(${JSON.stringify(store.directory)}), deadline = Date.now() + 20000;
for (;;) {
  try { store.mutate((s) => { s.bindings[${JSON.stringify(name.repeat(64))}] = { mode: "disabled" }; }); break; }
  catch (error) { if (!String(error).includes("locked") || Date.now() > deadline) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
}`;
    await Promise.all(["a", "b", "c", "d"].map((name) => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", tsxImport(), "--input-type=module", "-e", writer(name)], { stdio: ["ignore", "ignore", "pipe"] });
      let error = "";
      child.stderr.on("data", (data) => { error += data.toString(); });
      child.once("error", reject);
      child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(error)));
    })));
    const data = store.read();
    expect(data.generation).toBe(4);
    expect(Object.keys(data.bindings).sort()).toEqual(["a", "b", "c", "d"].map((name) => name.repeat(64)));
  });
  // OS-2784: a writer killed before its rename leaves its temp file and its lock (CR1 #5).
  it("reads the previous store past a killed writer, and writes again once its lock is removed", () => {
    const { store } = fixture();
    store.mutate(() => {});
    writeFileSync(`${store.file}.${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`, '{"version":1,"gen');
    mkdirSync(`${store.file}.lock`);
    expect(store.read().generation).toBe(1);
    expect(() => store.mutate(() => {})).toThrow("Managed credentials are locked");
    rmSync(`${store.file}.lock`, { recursive: true });
    store.mutate(() => {});
    expect(store.read().generation).toBe(2);
  });
  it("refuses concurrent writers without stealing their lock", () => {
    const { store } = fixture();
    store.mutate(() => {
      expect(() => store.mutate(() => {})).toThrow("locked");
    });
  });
});

it("leaves an unused store absent under a symlinked home ancestor", () => {
  const { dir } = fixture();
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "link"), "junction");
  const store = new CredentialStore(join(dir, "link", "config"));
  // Where Windows won't follow a junction a standard user made, the lookup proves nothing and the link is named (OS-2784).
  // Where it follows one (CR3 #5), nothing is there, as on POSIX.
  let followed = true;
  try { lstatSync(join(dir, "link", "config"), { throwIfNoEntry: false }); } catch { followed = false; }
  if (followed) expect(store.read().entries).toEqual({});
  else expect(() => store.read()).toThrow(`Service state requires canonical, private control-account directories under HOME. ${join(dir, "link")}`);
});

// OS-2784 CR3 #4: off Windows the config lock makes the folder, so a writer racing another first writer never meets EEXIST.
it("makes nothing before the config lock off Windows", () => {
  const { dir } = fixture();
  const store = new CredentialStore(join(dir, "missing", "convoy"));
  store.prepare();
  expect(existsSync(join(dir, "missing"))).toBe(windows);
});

it("holds a keyless entry exactly when it is an instance-role entry with one secret-free revision (OS-2732)", () => {
  const { store } = fixture();
  const iam = { provider: "bedrock" as const, region: "us-east-1", auth: "iam" as const };
  const entry = (aws: object, revisions: object[]) => ({ id: "id", enabled: true, current: 1, aws, revisions });
  store.mutate((s) => { s.entries.role = entry(iam, [{ revision: 1, createdAt: 1 }]) as never; });
  expect(store.read().entries.role?.aws).toEqual(iam);
  for (const invalid of [
    entry(iam, [{ revision: 1, secret: "token", createdAt: 1 }]),
    entry(iam, [{ revision: 1, createdAt: 1 }, { revision: 2, createdAt: 2 }]),
    entry({ provider: "bedrock", region: "us-east-1" }, [{ revision: 1, createdAt: 1 }]),
  ])
    expect(() => store.mutate((s) => { s.entries.bad = invalid as never; })).toThrow("Invalid managed credential update");
});
