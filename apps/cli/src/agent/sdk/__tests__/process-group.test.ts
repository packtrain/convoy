import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";

import { killProcessGroup, killThreadProcesses, killWindowsTree, oomKills, parseDarwinPsEnvs, prepareWorkerProcess, signalProcessTree, spawnOutsideJob, windowsCommandLine } from "../runtime/process-group.js";
import { isRunning } from "../../../__tests__/test-helpers.js";
import { createFakeChildProcess } from "./test-helpers.js";

describe("process group", () => {
  it("sends group SIGTERM then SIGKILL on posix", async () => {
    const child = createFakeChildProcess(1234);
    const calls: Array<{ pid: number; signal: NodeJS.Signals }> = [];

    const killImpl = (pid: number, signal: NodeJS.Signals) => {
      calls.push({ pid, signal });
      if (signal === "SIGKILL") {
        queueMicrotask(() => {
          child.emit("exit", 137, "SIGKILL");
        });
      }
    };

    await killProcessGroup(child, {
      platform: "darwin",
      terminateGraceMs: 1,
      forceKillGraceMs: 1,
      killImpl,
    });

    expect(calls[0]?.pid).toBe(-1234);
    expect(calls[0]?.signal).toBe("SIGTERM");
    expect(calls[1]?.signal).toBe("SIGKILL");
  });

  it("sweeps the group with SIGKILL once the parent exits on SIGTERM", async () => {
    const child = createFakeChildProcess(1234);
    const calls: Array<{ pid: number; signal: NodeJS.Signals }> = [];
    const killImpl = (pid: number, signal: NodeJS.Signals) => {
      calls.push({ pid, signal });
      if (signal === "SIGTERM") {
        queueMicrotask(() => child.emit("exit", 143, null));
      }
    };

    await killProcessGroup(child, { platform: "linux", terminateGraceMs: 50, forceKillGraceMs: 1, killImpl });

    expect(calls).toEqual([
      { pid: -1234, signal: "SIGTERM" },
      { pid: -1234, signal: "SIGKILL" },
    ]);
  });

  it("kills a real wrapper, child and grandchild, and spares a concurrent run's tree", async () => {
    const trees: Array<{ pids: number[] }> = [];
    const track = async () => { const tree = await startTree(); trees.push(tree); return tree; };
    // Windows: the helper waits for exit, so the tree is gone when the call returns (CR3 #6). POSIX signals are asynchronous.
    const gone = async (pids: number[]) => process.platform === "win32"
      ? expect(pids.filter(isRunning)).toEqual([])
      : expect.poll(() => pids.filter(isRunning), { timeout: 10_000 }).toEqual([]);
    const warn = vi.spyOn(console, "warn");
    try {
      const run = await track(), other = await track();
      await killProcessGroup(run.wrapper, { terminateGraceMs: 2_000, forceKillGraceMs: 2_000 });
      await gone(run.pids);
      expect(other.pids.filter(isRunning)).toEqual(other.pids);

      // Stop is not sticky: the next run of the same thread starts and is stopped alike.
      const next = await track();
      await signalProcessTree(next.wrapper, "SIGKILL");
      await gone(next.pids);
      expect(other.pids.filter(isRunning)).toEqual(other.pids);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      for (const pid of trees.flatMap((tree) => tree.pids)) if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }, 30_000);

  // A PID the run's root held may belong to a newer process by the time the helper runs (CR1 #1).
  it.runIf(process.platform === "win32")("never kills a tree that started after the kill was requested", async () => {
    const requestedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const newer = await startTree();
    try {
      await killWindowsTree(newer.wrapper.pid!, requestedAt);
      expect(newer.pids.filter(isRunning)).toEqual(newer.pids);
    } finally {
      for (const pid of newer.pids) if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }, 30_000);

  // A Windows PID, or an exited POSIX leader's own PID, may be someone else's now; a POSIX group the run started still needs its sweep (CR2 #5).
  it.each([
    ["linux", [[-4321, "SIGKILL"], [-4321, "SIGKILL"]]],
    ["win32", []],
  ] as const)("never signals an exited child's own PID, and sweeps its POSIX group: %s", async (platform, groupSignals) => {
    const child = Object.assign(createFakeChildProcess(4321), { exitCode: 0 });
    const kill = vi.spyOn(process, "kill").mockImplementation((() => true) as typeof process.kill);
    const direct = vi.spyOn(child, "kill");
    try {
      await signalProcessTree(child, "SIGKILL", platform);
      await killProcessGroup(child, { platform, terminateGraceMs: 1, forceKillGraceMs: 1 });
      expect(kill.mock.calls).toEqual(groupSignals);
      expect(direct).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  // OS-2986: an SSH session's job kills what is left in it when the session closes.
  it.runIf(process.platform === "win32")("starts a process outside this job, with only the given folder, environment and stdout", async () => {
    const cwd = realpathSync.native(tmpdir());
    const env = { SystemRoot: process.env.SystemRoot!, PATH: process.env.PATH!, CONVOY_PROBE: "ü & \"quoted\"" };
    const script = "console.log(JSON.stringify({ cwd: process.cwd(), env: Object.keys(process.env), probe: process.env.CONVOY_PROBE, arg: process.argv[1] })); setTimeout(() => {}, 60000)";
    const started = spawnOutsideJob(process.execPath, ["-e", script, 'a "b" c\\'], { cwd, env });
    let output = "";
    started.stdout.on("data", (chunk: Buffer) => { output += chunk; });
    const { pid, breakaway } = await started.started;
    try {
      // This suite runs in the VM's SSH session, whose job allows breakaway.
      expect(breakaway).toBe(true);
      await vi.waitFor(() => expect(output).toContain("\n"), { timeout: 10000 });
      const seen = JSON.parse(output);
      expect(seen).toMatchObject({ cwd, probe: "ü & \"quoted\"", arg: 'a "b" c\\' });
      expect(seen.env.map((name: string) => name.toUpperCase()).sort()).toEqual(["CONVOY_PROBE", "PATH", "SYSTEMROOT"]);
      expect(isRunning(pid)).toBe(true);
    } finally { await killWindowsTree(pid, Date.now()).catch(() => {}); started.stdout.destroy(); }
    expect(isRunning(pid)).toBe(false);
  }, 60000);

  it("quotes arguments as CommandLineToArgvW reads them", () => {
    expect(windowsCommandLine(["C:\\Program Files\\node.exe", "-e", "x", "", 'a "b"', "c\\", "d\\\\\"e"]))
      .toBe(String.raw`"C:\Program Files\node.exe" -e x "" "a \"b\"" c\ "d\\\\\"e"`);
  });

  it("signals the POSIX group, falling back to the child", () => {
    const child = createFakeChildProcess(4321);
    const calls: Array<[number, NodeJS.Signals]> = [];
    const kill = vi.spyOn(process, "kill").mockImplementation(((pid: number, signal: NodeJS.Signals) => {
      calls.push([pid, signal]);
      throw new Error("ESRCH");
    }) as typeof process.kill);
    const direct = vi.spyOn(child, "kill");
    try {
      void signalProcessTree(child, "SIGTERM", "linux");
    } finally {
      kill.mockRestore();
    }
    expect(calls).toEqual([[-4321, "SIGTERM"]]);
    expect(direct).toHaveBeenCalledWith("SIGTERM");
  });

  it.skipIf(process.platform === "win32")("sweeps this worker's escaped thread processes and spares another worker's", async () => {
    prepareWorkerProcess();
    const threadId = `thread_${randomUUID()}`;
    const ours = await startEscapee({ ...process.env, CONVOY_THREAD_ID: threadId });
    // Same thread, run by another worker on this host (a replaced session, say).
    const theirs = await startEscapee({ ...process.env, CONVOY_THREAD_ID: threadId, CONVOY_WORKER_ID: "other-worker" });

    try {
      await killProcessGroup(ours.child, { terminateGraceMs: 1_000, forceKillGraceMs: 1_000 });
      expect(isRunning(ours.escapedPid)).toBe(true);

      await killThreadProcesses([threadId]);
      await expect.poll(() => isRunning(ours.escapedPid), { timeout: 2_000 }).toBe(false);
      expect(isRunning(theirs.escapedPid)).toBe(true);
    } finally {
      for (const pid of [ours.escapedPid, theirs.escapedPid, theirs.child.pid!]) if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("reads only the environment part of macOS ps output", () => {
    const argv = [
      "  101 /usr/bin/node agent.js",
      "  102 grep CONVOY_THREAD_ID=t1",
    ].join("\n");
    const withEnv = [
      "  101 /usr/bin/node agent.js HOME=/Users/me CONVOY_THREAD_ID=t1",
      "  102 grep CONVOY_THREAD_ID=t1 HOME=/Users/me",
      "  103 /bin/sleep 5 CONVOY_THREAD_ID=t1",
    ].join("\n");

    expect(parseDarwinPsEnvs(argv, withEnv)).toEqual(new Map([
      [101, ["HOME=/Users/me", "CONVOY_THREAD_ID=t1"]],
      [102, ["HOME=/Users/me"]],
    ]));
  });

  it("drops a parent run's thread context, so a run never inherits another's attribution", () => {
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "parent.context");
    try {
      prepareWorkerProcess("darwin");
      expect(process.env.CONVOY_THREAD_CONTEXT).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === "linux")("raises the OOM score so the kernel picks agents before the service", () => {
    prepareWorkerProcess();
    expect(Number(readFileSync("/proc/self/oom_score_adj", "utf8"))).toBeGreaterThanOrEqual(300);
  });
});

it("counts the sandbox's own OOM kills, and none where no counter is mounted", () => {
  const folder = mkdtempSync(join(tmpdir(), "cv-oom-"));
  try {
    const events = join(folder, "memory.events");
    expect(oomKills(events)).toBe(0);
    writeFileSync(events, "low 0\noom 5\noom_kill 3\noom_group_kill 9\n");
    expect(oomKills(events)).toBe(3);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** Starts a child that spawns a setsid'd sleep (Node's detached) and stays alive. */
async function startEscapee(env: NodeJS.ProcessEnv): Promise<{ child: ChildProcess; escapedPid: number }> {
  const script = "const c=require('child_process').spawn('sleep',['300'],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid);setInterval(()=>{},1e3)";
  const child = spawn(process.execPath, ["-e", script], { detached: true, env });
  const [line] = (await once(child.stdout!, "data")) as [Buffer];
  return { child, escapedPid: Number(line.toString().trim()) };
}

/** A runtime-shaped tree: wrapper → child → grandchild, each a real Node process; the wrapper owns its group like a runtime spawn. */
async function startTree(): Promise<{ wrapper: ChildProcess; pids: number[] }> {
  const level = (depth: number): string => depth === 0
    ? "setInterval(()=>{},1e3)"
    : `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(level(depth - 1))}],{stdio:['ignore','inherit','ignore']});console.log(c.pid);setInterval(()=>{},1e3)`;
  const wrapper = spawn(process.execPath, ["-e", level(2)], { detached: process.platform !== "win32", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const pids = [wrapper.pid!];
  let buffer = "";
  for await (const chunk of wrapper.stdout!) {
    buffer += String(chunk);
    const found = buffer.split(/\s+/).filter(Boolean).map(Number);
    if (found.length >= 2) { pids.push(...found.slice(0, 2)); break; }
  }
  return { wrapper, pids };
}
