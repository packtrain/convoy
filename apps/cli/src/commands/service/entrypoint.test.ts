import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { serviceRequest } from "./client.js";
import { isRunning, tsxImport } from "../../__tests__/test-helpers.js";
import { projectIdentity } from "../project/validators.js";

it.skipIf(process.platform !== "linux").each(["diagnostic", "closed-output"])("runs the real service entrypoint: %s", async (kind) => {
  const home = mkdtempSync(join(tmpdir(), "cv-entry-")); const preload = join(home, "preload.mjs");
  const socket = join(home, ".convoy/service/control.sock"); let pid: number | undefined;
  const entry = fileURLToPath(new URL("../../../bin/convoy.ts", import.meta.url));
  mkdirSync(join(home, ".config/convoy"), { recursive: true });
  if (kind === "diagnostic") writeFileSync(join(home, ".config/convoy/config.toml"), `
[profiles.a]
name="A"
url="https://example.com"
api_key="private-fixture-key"
project_id="p"
paths=["/missing"]
[profiles.a.project_isolation]
identity="${"a".repeat(64)}"
organization_id="o"
`);
  // A worker on an environment-minted key waits for its enrollment's first accepted heartbeat (CR round 2 #2).
  const minted = projectIdentity("https://127.0.0.1:9", "o", "p");
  if (kind === "closed-output") writeFileSync(join(home, ".config/convoy/config.toml"), `
[profiles.a]
name="A"
url="https://127.0.0.1:9"
api_key="worker-fixture-key"
project_id="p"
paths=["${join(home, "a")}"]
[profiles.a.project_isolation]
identity="${minted}"
organization_id="o"
environment_key_id="k1"
`);
  const registrations = kind === "closed-output" ? [{ identity: minted, path: join(home, "a"), uid: 20000, active: false, status: "stopped" }] : [];
  // An isolated service heartbeats its enrollments too (OS-2668); this backend never answers, so it stays connecting.
  mkdirSync(join(home, ".convoy"), { mode: 0o700 });
  writeFileSync(join(home, ".convoy/environment.json"), JSON.stringify({ schema: 1, mode: "isolated",
    enrollments: [{ url: "https://127.0.0.1:9", environmentId: "e1", apiKey: "environment-fixture-key", name: "Box" }] }), { mode: 0o600 });
  writeFileSync(preload, `
import fs from 'node:fs'; import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module';
const exists=fs.existsSync, sync=cp.spawnSync;
fs.existsSync=p=>p==='/etc/convoy-projects.json'||exists(p);
cp.spawnSync=(cmd,args,opts)=>cmd==='sudo'?{status:0,stdout:JSON.stringify({workspace:${JSON.stringify(home)},registrations:${JSON.stringify(registrations)}})}:sync(cmd,args,opts);
syncBuiltinESMExports();
if (${JSON.stringify(kind)}==='closed-output' && process.argv[1].includes('service-entrypoint')) setTimeout(()=>process.stderr.write('late diagnostic\\n'),700);
`);
  try {
    const result = spawnSync(process.execPath, ["--import", tsxImport(), "--import", preload, entry, "service", "start", "-b"], {
      env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 30000,
    });
    if (kind === "diagnostic") {
      expect(result.status, String(result.error)).toBe(1);
      expect(result.stderr).toContain("Invalid service registration snapshot");
      expect(result.stderr).not.toContain("private-fixture-key");
    } else {
      expect(result.status, result.stderr || String(result.error)).toBe(0);
      pid = (await serviceRequest(socket, { op: "status" })).pid;
      await new Promise((resolve) => setTimeout(resolve, 900));
      await expect(serviceRequest(socket, { op: "status" })).resolves.toMatchObject({ ok: true, pid, mode: "isolated",
        enrollments: [{ url: "https://127.0.0.1:9", environmentId: "e1", state: "connecting", name: "Box" }], profiles: [] });
      expect((await serviceRequest(socket, { op: "inspect" })).result).toMatchObject({ mode: "isolated" });
      await serviceRequest(socket, { op: "stop" });
    }
  } finally {
    if (pid) { try { process.kill(pid, "SIGTERM"); } catch { /* Owner already stopped. */ } }
    rmSync(home, { recursive: true, force: true });
  }
}, 45000);

it("advertises service management without the removed serve command",()=>{
 const entry=fileURLToPath(new URL("../../../bin/convoy.ts",import.meta.url));
 const result=spawnSync(process.execPath,["--import",tsxImport(),entry,"--help"],{encoding:"utf8"});
 expect(result.status).toBe(0);
 expect(result.stdout).toMatch(/\n\s+service\b/);
 expect(result.stdout).not.toMatch(/\n\s+serve\b/);
}, process.platform === "win32" ? 120000 : 30000);

// Windows runs it too (OS-2986): no mode record there, and its control endpoint is the pipe record.
it("starts a shared service without the launcher or flock, gives two simultaneous starts one owner, and restarts", async () => {
  const windows = process.platform === "win32";
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), "cv-shared-entry-"));
  const entry = fileURLToPath(new URL("../../../bin/convoy.ts", import.meta.url));
  const socket = join(home, ".convoy/service", windows ? "control.json" : "control.sock");
  const start = () => new Promise<{ status: number | null; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", tsxImport(), entry, "service", "start", "-b"], {
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: windows ? process.env.PATH : "/usr/bin:/bin" }, stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = ""; child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), windows ? 180000 : 60000);
    child.once("close", (status) => { clearTimeout(timer); resolve({ status, stderr }); });
  });
  let current: number | undefined;
  try {
    const results = await Promise.all([start(), start()]);
    expect(results.map(result => result.status).sort(), results.map(result => result.stderr).join("\n")).toEqual([0, 1]);
    expect(results.find(result => result.status === 1)!.stderr).toContain("Service already running");
    const status = await serviceRequest(socket, { op: "status" }); current = status.pid;
    expect([status.mode, status.concurrency]).toEqual(["shared", undefined]);
    if (windows) expect(existsSync(join(home, ".convoy/environment.json"))).toBe(false);
    else expect(readFileSync(join(home, ".convoy/environment.json"), "utf8")).toContain('"shared"');
    const second = await start();
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("Service already running");
    await serviceRequest(socket, { op: "stop" });
    await vi.waitFor(() => expect(isRunning(status.pid!)).toBe(false), { timeout: 15000 });
    current = undefined;
    // Its only Desktop project is disconnected, so no worker runs (CR OS-3392 round 2 #9).
    mkdirSync(join(home, ".config/convoy"), { recursive: true });
    writeFileSync(join(home, ".config/convoy/config.toml"), `[settings]
concurrency=3
[profiles.desktop-${"a".repeat(32)}]
name="A"
url="https://127.0.0.1:9"
api_key="k"
project_id="p"
project_mode="shared"
project_organization="o"
disconnected=true
paths=['${join(home, "a")}']
`);
    const restarted = await start();
    expect(restarted.status, restarted.stderr).toBe(0);
    const again = await serviceRequest(socket, { op: "status" }); current = again.pid;
    expect([again.concurrency, again.profiles]).toEqual([3, []]);
    expect(again.epoch).not.toBe(status.epoch);
    await serviceRequest(socket, { op: "stop" });
    await vi.waitFor(() => expect(isRunning(again.pid!)).toBe(false), { timeout: 15000 });
    current = undefined;
  } finally {
    // Whatever failed, a service this HOME started is stopped through its own endpoint, never by a PID (CR2 #11).
    await serviceRequest(socket, { op: "stop" }).catch(() => {});
    if (current) await vi.waitFor(() => expect(isRunning(current!)).toBe(false), { timeout: 15000 }).catch(() => {});
    await vi.waitFor(() => rmSync(home, { recursive: true, force: true }), { timeout: 15000 });
  }
}, process.platform === "win32" ? 480000 : 120000);
