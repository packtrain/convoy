import { createServer } from "node:http";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { runService } from "./workflow.js";
import { servicePaths } from "./paths.js";
import { ServiceClient, serviceRequest } from "./client.js";
import { listenTestService, testServiceKey, tsxImport } from "../../__tests__/test-helpers.js";

const windows = process.platform === "win32";

it("runs two actual terminal clients and run commands against the service", async () => {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), "cv-attach-"));
  const calls: Array<{ path: string; args: Array<Record<string, unknown>> }> = [];
  const backend = createServer((request, response) => {
    let body = "";
    request.on("data", data => { body += data; });
    request.on("end", () => {
      const call = JSON.parse(body); calls.push(call);
      const value = call.path.endsWith("listServiceSummaries") ? { page: [{ threadId: "thread-a", status: "streaming" }], isDone: true, continueCursor: "" }
        : call.path.endsWith("getSummary") ? { threadId: "thread-a", projectId: "project-a" }
        : call.path.endsWith("listServiceRuns") ? { page: [{ messageId: "message-a", runId: "run-a", status: "streaming" }], isDone: true, continueCursor: "" }
        : call.path.endsWith("getServiceRunLogs") ? { run: { status: "completed" }, page: [{ order: 0, eventJson: '{"kind":"text","text":"hello"}', truncated: false }], cursor: 0, hasMore: false } : null;
      response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ status: "success", value }));
    });
  });
  await new Promise<void>(resolve => backend.listen(0, "127.0.0.1", resolve));
  const port = (backend.address() as import("node:net").AddressInfo).port;
  const paths = servicePaths(home);
  const entries = ["a", "b"].map(key => ({ key, identity: key.repeat(64), config: {
    convexUrl: `http://127.0.0.1:${port}`, apiKey: `private-${key}`, projectId: `project-${key}`, organizationId: "org", profileKey: key,
  } }));
  const service = await runService(paths, entries, () => spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0));"]), 1000, 100);
  const children: ChildProcessWithoutNullStreams[] = [];
  const launch = (args: string[]) => {
    const child = spawn(process.execPath, ["--import", tsxImport(), fileURLToPath(new URL("../../../bin/convoy.ts", import.meta.url)), ...args], { env: { ...process.env, HOME: home, USERPROFILE: home } });
    children.push(child); let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout += data; }); child.stderr.on("data", data => { stderr += data; });
    const done = new Promise<number | null>(resolve => child.once("close", resolve));
    return { child, done, output: () => stdout, error: () => stderr };
  };
  try {
    const a = launch(["attach", "--profile", "a", "--json"]), b = launch(["attach", "--profile", "b", "--json"]);
    await vi.waitFor(() => { expect(a.output()).toContain('"snapshot"'); expect(b.output()).toContain('"snapshot"'); }, { timeout: windows ? 90000 : 30000 });
    expect(a.output()).not.toContain('"profile":"b"');
    // Windows can't send a child Ctrl+C; a kill there only proves the service outlives the viewer.
    a.child.kill("SIGINT"); expect(await a.done).toBe(windows ? null : 0);
    expect((await serviceRequest(paths.socket, { op: "status" })).profiles).toHaveLength(2);
    expect(b.child.exitCode).toBeNull();
    for (const args of [["list"], ["get", "thread-a"], ["history", "thread-a"], ["logs", "thread-a", "--message", "message-a"], ["cancel", "thread-a", "--run", "run-a"]]) {
      const command = launch(["service", "runs", ...args, "--profile", "a", "--json"]);
      expect(await command.done, command.error()).toBe(0);
      expect(command.output()).not.toContain("private-a");
      expect(command.output().trim()).not.toBe("");
    }
    const cancellation = calls.find(call => call.path.endsWith("cancelProcessing"));
    expect(cancellation?.args[0]).toMatchObject({ apiKey: "private-a", threadId: "thread-a", expectedRunId: "run-a" });
    b.child.kill("SIGINT"); expect(await b.done).toBe(windows ? null : 0);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    await service.close(); await new Promise<void>(resolve => backend.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
// Each CLI start on the VM takes about 5 s.
}, windows ? 240000 : 60000);

it("detaches a real attach subprocess when stdout is blocked", async () => {
  const { serviceServer } = await import("./server.js");
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), "cv-blocked-")); const { directory } = servicePaths(home); const key = testServiceKey();
  const control = serviceServer(() => ({ pid: 1, profiles: [] }), async () => ({}), () => {}, key);
  // The attach CLI finds the service at its usual endpoint.
  const endpoint = windows ? await listenTestService(control.server, directory, key) : servicePaths(home).socket;
  if (!windows) await new Promise<void>(resolve => control.server.listen(endpoint, resolve));
  const child = spawn(process.execPath, ["--import", tsxImport(), fileURLToPath(new URL("../../../bin/convoy.ts", import.meta.url)), "attach", "--json"], { env: { ...process.env, HOME: home, USERPROFILE: home } });
  let stderr = ""; child.stderr.on("data", data => { stderr += data; });
  let publish: ReturnType<typeof setInterval> | undefined;
  try {
    // Windows: the viewer's snapshot is read first, so the drop below is of a subscribed viewer, then stdout is never
    // read again and its pipe fills (CR2 #12). Elsewhere stdout is never read at all. Bounded, and inside the cleanup (CR3 #7).
    if (windows) {
      await new Promise<void>((resolve, reject) => {
        let seen = "";
        const timer = setTimeout(() => reject(new Error(`No snapshot: ${stderr}`)), 60000);
        child.once("exit", () => reject(new Error(`Viewer exited: ${stderr}`)));
        const read = (chunk: Buffer) => { seen += chunk; if (seen.includes('"snapshot"')) { clearTimeout(timer); child.stdout.off("data", read); child.stdout.pause(); resolve(); } };
        child.stdout.on("data", read);
      });
    }
    publish = setInterval(() => { for (let i = 0; i < 20; i++) control.publish({ text: "x".repeat(2000) }, "a"); }, 10);
    if (windows) {
      // Windows writes to a pipe synchronously, so the viewer blocks in its write until killed (OS-2986). The service
      // must not: once its send buffer passes the limit it drops the viewer, then serves the next client.
      const connections = () => new Promise<number>(resolve => control.server.getConnections((_, count) => resolve(count)));
      await vi.waitFor(async () => expect(await connections()).toBe(0), { timeout: 20000 });
      const other = await ServiceClient.open(endpoint);
      expect(other.hello?.capabilities).toContain("attach-v1");
      other.close();
      expect(child.exitCode).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(child.exitCode, stderr).toBe(1), { timeout: 20000 });
    expect(stderr).toMatch(/stdout.*(slow|blocked)|output.*(slow|blocked)/i);
    expect(control.server.listening).toBe(true);
  } finally { if (publish) clearInterval(publish); child.kill("SIGKILL"); child.stdout.destroy(); control.dispose(); await new Promise<void>(resolve => control.server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
}, windows ? 180000 : 60000);
