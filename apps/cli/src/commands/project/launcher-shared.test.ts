import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubPlatform, writeNodeCommand } from "../../__tests__/test-helpers.js";
import { claudeSubscriptionSignedIn, detectSharedRuntimes, sharedRuntimeStates, sharedShell, spawnSharedWorker, watchSharedLogins } from "./launcher.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// A worker that reports how it started and its frame, without waiting for stdin to end: the service keeps it open.
const REPORT_FRAME = `let input = ""; process.stdin.on("data", c => { input += c; if (input.includes("\\n")) {
  console.log(JSON.stringify({ env: process.env, cwd: process.cwd(), frame: JSON.parse(input) })); process.exit(0); } });`;

// The next test is its Windows counterpart.
it.skipIf(process.platform === "win32")("spawns the worker as this account with a trimmed environment, the runtimes' config homes, the starting PATH and one frame", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cv-shared-")); dirs.push(dir);
  const worker = join(dir, "worker.mjs");
  writeFileSync(worker, REPORT_FRAME);
  vi.stubEnv("PATH", `/opt/homebrew/bin:${process.env.PATH}`);
  vi.stubEnv("SECRET_TOKEN", "leak");
  vi.stubEnv("TERM", "xterm");
  vi.stubEnv("CODEX_HOME", "/home/node/.codex-local");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "/home/node/.claude");
  vi.stubEnv("CONVOY_ANTIGRAVITY_EXECUTABLE", "/opt/agy/custom-agy");
  // Status and sign-in honor these, so the worker must launch the same executables (CR1 #15).
  vi.stubEnv("CONVOY_CLAUDE_EXECUTABLE", "bin/my-claude");
  vi.stubEnv("CONVOY_CODEX_EXECUTABLE", "/opt/codex/codex");
  vi.stubEnv("CONVOY_COPILOT_EXECUTABLE", "/opt/copilot");
  vi.stubEnv("COPILOT_HOME", "/home/node/.copilot-local");
  let output = "";
  const child = spawnSharedWorker({ key: "a", identity: "a".repeat(64), path: "/code/a",
    config: { convexUrl: "https://example.convex.cloud", apiKey: "k", projectId: "p", organizationId: "o", profileKey: "a", mode: "shared" } }, worker, []);
  child.stdout!.on("data", (chunk: Buffer) => { output += chunk; });
  await new Promise(resolve => child.once("close", resolve));
  const result = JSON.parse(output);
  expect(Object.keys(result.env).filter(key => !key.startsWith("__CF")).sort()).toEqual(["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CONVOY_ANTIGRAVITY_EXECUTABLE", "CONVOY_CLAUDE_EXECUTABLE", "CONVOY_CODEX_EXECUTABLE", "CONVOY_COPILOT_EXECUTABLE", "COPILOT_HOME", "HOME", "LANG", "PATH", "TERM"].filter(key => key !== "LANG" || process.env.LANG));
  expect(result.env.CODEX_HOME).toBe("/home/node/.codex-local");
  expect(result.env).toMatchObject({ CONVOY_COPILOT_EXECUTABLE: resolve("/opt/copilot"), COPILOT_HOME: resolve("/home/node/.copilot-local") });
  // The worker runs in /, so a relative override is made absolute against the caller's folder.
  expect(result.env.CONVOY_CLAUDE_EXECUTABLE).toBe(resolve("bin/my-claude"));
  expect(result.env.PATH.startsWith("/opt/homebrew/bin:")).toBe(true);
  expect(result.cwd).toBe("/");
  expect(result.frame).toEqual({ convexUrl: "https://example.convex.cloud", apiKey: "k", projectId: "p", organizationId: "o", profileKey: "a",
    mode: "shared", paths: ["/code/a"], projectIdentity: "a".repeat(64) });
});

it("reads a detect-only worker's runtimes, however large, says it can't tell when the worker fails, and ends it on a stop (OS-3356)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cv-shared-")); dirs.push(dir);
  const entry = { key: "a", identity: "a".repeat(64), path: "/code/a",
    config: { convexUrl: "https://example.convex.cloud", apiKey: "k", projectId: "p", organizationId: "o", profileKey: "a", mode: "shared" as const } };
  const run = (body: string, signal = new AbortController().signal) => {
    const worker = join(dir, "worker.mjs");
    writeFileSync(worker, body);
    return detectSharedRuntimes(entry, signal, item => spawnSharedWorker(item, worker, [], true));
  };
  // Larger than one pipe chunk, after a line that is no event.
  const runtimes = await run(`let input = ""; process.stdin.on("data", c => { input += c; if (!input.includes("\\n")) return;
    if (!JSON.parse(input).detectOnly || process.argv[2] !== "detect") process.exit(1);
    console.log("a warning"); process.stdout.write(JSON.stringify({ v: 1, event: "runtimes", availableClis: [{ type: "codex", version: "1", models: Array(20000).fill("model") }], loggedOut: ["codex"], logins: { codex: "signed-out" } }) + "\\n", () => process.exit(0)); });`);
  expect(runtimes).toMatchObject({ availableClis: [{ type: "codex", version: "1" }], loggedOut: ["codex"], logins: { codex: "signed-out" } });
  expect((runtimes!.availableClis[0] as unknown as { models: string[] }).models).toHaveLength(20000);
  await expect(run("process.exit(1)")).resolves.toBeUndefined();
  // Past the limit it gives up once, whatever else arrives (CR OS-3392 round 1 #18).
  const kill = vi.fn(), chatty = Object.assign(new EventEmitter(), { stdin: { end: vi.fn() }, stderr: { resume() {} }, stdout: Object.assign(new EventEmitter(), { setEncoding() { return this; } }), kill });
  const flooded = detectSharedRuntimes(entry, new AbortController().signal, () => chatty as never);
  for (let n = 0; n < 12; n++) chatty.stdout.emit("data", "x".repeat(1024 * 1024));
  await expect(flooded).resolves.toBeUndefined();
  expect(chatty.stdin.end).toHaveBeenCalledOnce();
  const stop = new AbortController();
  const stopped = run("setInterval(() => {}, 1000);", stop.signal);
  stop.abort();
  await expect(stopped).resolves.toBeUndefined();
  // It gets the time to end what it started, such as OpenCode's server in a process group of its own (CR OS-3359 round 4 #9).
  const marker = join(dir, "ended"), started = join(dir, "started"), asked = new AbortController();
  const ending = run(`import fs from "node:fs";
    process.once("exit", () => fs.writeFileSync(${JSON.stringify(marker)}, "")); process.stdin.on("data", () => fs.writeFileSync(${JSON.stringify(started)}, "")).on("end", () => process.exit(0));`, asked.signal);
  await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 5000 });
  asked.abort();
  await ending;
  await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 1500 });
});

// OS-2782: the second hop, service to worker; command.test.ts covers the first. Only the allowlist and the overrides pass.
it("spawns the worker on Windows with the allowlist, the runtime overrides and the profile as its folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cv-shared-")); dirs.push(dir);
  const worker = join(dir, "worker.mjs");
  writeFileSync(worker, REPORT_FRAME);
  // stubEnv, not a replaced process.env: a plain-object env leaked into later spawns on Node 24.
  for (const [name, value] of Object.entries({ USERPROFILE: "C:\\Users\\me", APPDATA: "C:\\Users\\me\\AppData\\Roaming", PATHEXT: ".COM;.EXE", ComSpec: "C:\\Windows\\system32\\cmd.exe",
    CODEX_HOME: "C:\\codex", CONVOY_CLAUDE_EXECUTABLE: "/opt/claude/claude.exe", AWS_BEARER_TOKEN_BEDROCK: "provider-secret", GITHUB_TOKEN: "other-secret", TERM: "xterm", LANG: "C.UTF-8" })) vi.stubEnv(name, value);
  let output = "";
  stubPlatform("win32");
  const child = spawnSharedWorker({ key: "a", identity: "a".repeat(64), path: "C:\\code\\a",
    config: { convexUrl: "https://example.convex.cloud", apiKey: "k", projectId: "p", organizationId: "o", profileKey: "a", mode: "shared" } }, worker, []);
  child.stdout!.on("data", (chunk: Buffer) => { output += chunk; });
  await new Promise(resolve => child.once("close", resolve));
  const result = JSON.parse(output);
  expect(result.env).toMatchObject({ USERPROFILE: "C:\\Users\\me", APPDATA: "C:\\Users\\me\\AppData\\Roaming", PATHEXT: ".COM;.EXE",
    ComSpec: "C:\\Windows\\system32\\cmd.exe", CODEX_HOME: "C:\\codex", CONVOY_CLAUDE_EXECUTABLE: resolve("/opt/claude/claude.exe") });
  for (const name of ["AWS_BEARER_TOKEN_BEDROCK", "GITHUB_TOKEN", "TERM", "LANG"]) expect(result.env).not.toHaveProperty(name);
  expect(result.cwd).toBe(homedir());
  expect(result.frame).toMatchObject({ mode: "shared", paths: ["C:\\code\\a"], projectIdentity: "a".repeat(64) });
});

describe("shared runtime states (OS-2247)", () => {
  const fake = (scripts: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "cv-shared-bin-")); dirs.push(dir);
    for (const [name, script] of Object.entries(scripts)) writeNodeCommand(dir, name, script);
    vi.stubEnv("PATH", dir);
  };
  /** A fake that records how it was called. */
  const recorder = (who: string, out: string) => `require("node:fs").writeFileSync(${JSON.stringify(out)}, [${JSON.stringify(who)}, ...process.argv.slice(2)].join(" "));`;
  const signedOutCodex = `console.error("Not logged in"); process.exitCode = 1;`;
  const print = (value: object | string) => `console.log(${JSON.stringify(typeof value === "string" ? value : JSON.stringify(value))});`;
  afterEach(() => { vi.unstubAllEnvs(); });
  it("finds runtimes on PATH and asks each one's own status command", async () => {
    fake({ codex: signedOutCodex, claude: print({ loggedIn: true, email: "a@example.com" }), opencode: "" });
    expect(await sharedRuntimeStates()).toEqual({ codex: { installed: true, login: "signed-out" }, "claude-code": { installed: true, login: "signed-in" },
      cursor: { installed: false, login: "unknown" }, opencode: { installed: true, login: "unknown" }, antigravity: { installed: false, login: "unknown" } });
  });
  it("counts a Claude.ai login only, not Bedrock or an API key, as the subscription (OS-2835)", async () => {
    fake({ claude: print({ loggedIn: true, authMethod: "claude.ai", storedClaudeAiLogin: true }) });
    expect(await claudeSubscriptionSignedIn()).toBe(true);
    fake({ claude: print({ loggedIn: true, authMethod: "third_party" }) });
    expect(await claudeSubscriptionSignedIn()).toBe(false);
    // Bedrock settings mask a stored login unless the probe turns the cloud flags off, as the key's run does.
    fake({ claude: `if (process.argv[3].includes('"CLAUDE_CODE_USE_BEDROCK":"0"') && process.env.CLAUDE_CODE_USE_MANTLE === "0") {
      ${print({ loggedIn: true, authMethod: "claude.ai", storedClaudeAiLogin: true })} } else { ${print({ loggedIn: true, authMethod: "third_party" })} }` });
    expect(await claudeSubscriptionSignedIn()).toBe(true);
    fake({});
    expect(await claudeSubscriptionSignedIn()).toBe(false);
  });
  it("reads agy's version only and flags one below the floor (OS-2474)", async () => {
    fake({ antigravity: print("1.5.11") });
    expect((await sharedRuntimeStates()).antigravity).toEqual({ installed: true, login: "unknown", unusable: "1.5.11 is older than Convoy supports" });
    fake({ antigravity: print("1.5.14") });
    expect((await sharedRuntimeStates()).antigravity).toEqual({ installed: true, login: "unknown" });
  });
  it("finds agy the way the worker does: the override, then agy, then antigravity (OS-2474)", async () => {
    fake({ agy: print("1.5.14") });
    expect((await sharedRuntimeStates()).antigravity).toEqual({ installed: true, login: "unknown" });
    fake({ agy: print("1.5.14"), antigravity: print("1.5.11") });
    expect((await sharedRuntimeStates()).antigravity).toEqual({ installed: true, login: "unknown" });
    const dir = mkdtempSync(join(tmpdir(), "cv-agy-override-")); dirs.push(dir);
    vi.stubEnv("CONVOY_ANTIGRAVITY_EXECUTABLE", writeNodeCommand(dir, "my-agy", print("1.5.11")));
    expect((await sharedRuntimeStates()).antigravity).toMatchObject({ installed: true, unusable: "1.5.11 is older than Convoy supports" });
  });
  // The agy test above covers its own override; Codex's status probe used PATH only (CR1 #6).
  it("asks the Codex the worker runs: CONVOY_CODEX_EXECUTABLE before PATH (OS-2780)", async () => {
    fake({ codex: signedOutCodex });
    const dir = mkdtempSync(join(tmpdir(), "cv-codex-override-")); dirs.push(dir);
    vi.stubEnv("CONVOY_CODEX_EXECUTABLE", writeNodeCommand(dir, "my-codex", print("Logged in using an API key - sk-***")));
    expect((await sharedRuntimeStates()).codex).toEqual({ installed: true, login: "signed-in" });
  });
  // Status and login must reach the same Codex; login used PATH's (CR3 #4).
  it("runs the Codex sign-in with the executable the status check found (OS-2780)", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "cv-codex-login-")), "args"); dirs.push(join(out, ".."));
    fake({ codex: recorder("path", out) });
    const dir = mkdtempSync(join(tmpdir(), "cv-codex-override-")); dirs.push(dir);
    vi.stubEnv("CONVOY_CODEX_EXECUTABLE", writeNodeCommand(dir, "my-codex", recorder("override", out)));
    await sharedShell(tmpdir(), undefined, "codex");
    expect(readFileSync(out, "utf8").trim()).toBe("override login --device-auth");
  });
  // Claude's status, subscription probe and sign-in found `claude` on PATH while launch used the override (OS-2984).
  it("asks and signs in the Claude Code a run launches: CONVOY_CLAUDE_EXECUTABLE before PATH (OS-2984)", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "cv-claude-login-")), "args"); dirs.push(join(out, ".."));
    fake({ claude: `${print({ loggedIn: false })} ${recorder("path", out)} process.exitCode = 1;` });
    const dir = mkdtempSync(join(tmpdir(), "cv-claude-override-")); dirs.push(dir);
    vi.stubEnv("CONVOY_CLAUDE_EXECUTABLE", writeNodeCommand(dir, "my-claude", `${recorder("override", out)} ${print({ loggedIn: true, authMethod: "claude.ai", storedClaudeAiLogin: true })}`));
    expect((await sharedRuntimeStates())["claude-code"]).toEqual({ installed: true, login: "signed-in" });
    expect(await claudeSubscriptionSignedIn()).toBe(true);
    await sharedShell(tmpdir(), undefined, "claude-code");
    expect(readFileSync(out, "utf8").trim()).toBe("override auth login");
  });
  // The lookup is awaited after the first abort check, and the listener comes only with the spawn (CR3 #7).
  it("starts no Claude Code sign-in canceled during the executable lookup", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "cv-claude-login-")), "args"); dirs.push(join(out, ".."));
    const dir = mkdtempSync(join(tmpdir(), "cv-claude-override-")); dirs.push(dir);
    vi.stubEnv("CONVOY_CLAUDE_EXECUTABLE", writeNodeCommand(dir, "my-claude", recorder("override", out)));
    const abort = new AbortController();
    const login = sharedShell(tmpdir(), abort.signal, "claude-code");
    abort.abort();
    await expect(login).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(existsSync(out)).toBe(false);
  });
  // An unresolved runtime fell back to /bin/sh, where PATH's copy or ENOENT answered instead (CR1 #14).
  it.each([["claude-code", "Claude Code"], ["codex", "Codex"]] as const)("refuses %s's sign-in when the resolver finds none, without a shell", async (runtime, name) => {
    fake({});
    await expect(sharedShell(tmpdir(), undefined, runtime)).rejects.toThrow(`${name} is not installed on this account.`);
  });
  // The test above covers a missing runtime; Windows has no /bin/sh to run these two (OS-2987).
  it.each(["cursor", "opencode"] as const)("refuses %s's sign-in on Windows, naming the command to run", async (runtime) => {
    stubPlatform("win32");
    await expect(sharedShell(tmpdir(), undefined, runtime)).rejects.toThrow("from Convoy is unsupported on Windows. Run ");
  });
  it.each([["exits 1", `console.error("boom"); process.exitCode = 1;`], ["prints no version", `console.log("hello");`]])("flags an agy whose version probe %s as unusable (OS-2474)", async (_, body) => {
    fake({ agy: body });
    expect((await sharedRuntimeStates()).antigravity).toEqual({ installed: true, login: "unknown", unusable: "did not report its version" });
  });
  it("runs agy's sign-in with the executable the worker uses (OS-2474)", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "cv-agy-login-")), "args"); dirs.push(join(out, ".."));
    fake({ agy: recorder("agy", out) });
    await sharedShell(tmpdir(), undefined, "antigravity");
    expect(readFileSync(out, "utf8").trim()).toBe("agy acp --login");
  });
  // Only Cursor and OpenCode sign in through /bin/sh, which Convoy refuses on Windows.
  it.skipIf(process.platform === "win32")("stops the runtime itself when a shared login is aborted (OS-2248)", async () => {
    const pidFile = join(mkdtempSync(join(tmpdir(), "cv-shared-pid-")), "pid"); dirs.push(join(pidFile, ".."));
    // Cursor's login has an env prefix, so /bin/sh would otherwise fork it instead of exec'ing it.
    fake({ "cursor-agent": `if (process.env.NO_OPEN_BROWSER === "1") require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30_000);` });
    const abort = new AbortController();
    const login = sharedShell(tmpdir(), abort.signal, "cursor");
    await vi.waitFor(() => expect(readFileSync(pidFile, "utf8")).toMatch(/\d/), { timeout: 10_000 }); // Slow CI starts the shell late.
    abort.abort();
    await expect(login).rejects.toThrow();
    const pid = Number(readFileSync(pidFile, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
  });
  it("reports unknown, never signed-out, when a status command gives no clear answer", async () => {
    fake({ codex: `console.error("error: keyring unavailable"); process.exitCode = 1;`, claude: `console.log("not json"); process.exitCode = 1;` });
    expect(await sharedRuntimeStates()).toMatchObject({ codex: { installed: true, login: "unknown" }, "claude-code": { installed: true, login: "unknown" } });
  });

  describe("login watch (OS-2654)", () => {
    // claude reads as signed in once its credentials file exists.
    const claudeHome = () => {
      const home = mkdtempSync(join(tmpdir(), "cv-claude-home-")); dirs.push(home);
      vi.stubEnv("CLAUDE_CONFIG_DIR", home);
      vi.stubEnv("CODEX_HOME", join(home, "missing-codex"));
      fake({ claude: `const loggedIn = require("node:fs").existsSync(${JSON.stringify(join(home, ".credentials.json"))}); console.log(JSON.stringify({ loggedIn })); process.exitCode = loggedIn ? 0 : 1;` });
      return home;
    };
    afterEach(() => { vi.useRealTimers(); });
    it("rechecks when the runtime's credentials file appears", async () => {
      const home = claudeHome(), report = vi.fn();
      const stop = watchSharedLogins(["claude-code"], report);
      try {
        writeFileSync(join(home, ".credentials.json"), "{}");
        await vi.waitFor(() => expect(report).toHaveBeenCalledWith([]), { timeout: 5000 });
      } finally { stop(); }
    });
    it("rechecks a logged-out runtime every 30 s and all runtimes every 5 min", async () => {
      const home = claudeHome(), report = vi.fn();
      vi.useFakeTimers({ toFake: ["setInterval"] });
      const stop = watchSharedLogins([], report);
      try {
        rmSync(join(home, ".credentials.json"), { force: true });
        await vi.advanceTimersByTimeAsync(4.5 * 60_000);
        expect(report).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(["claude-code"]));
        writeFileSync(join(home, ".credentials.json"), "{}");
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith([]));
      } finally { stop(); }
    });
  });
});
