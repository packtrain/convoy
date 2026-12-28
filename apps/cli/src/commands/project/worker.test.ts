import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tsxImport } from "../../__tests__/test-helpers.js";
import * as fs from "node:fs";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { projectIdentity } from "./validators.js";
const mocks = vi.hoisted(() => ({ query: vi.fn(), close: vi.fn(), profile: vi.fn(), connect: vi.fn(), runtimes: vi.fn() }));
vi.mock("../../lib/config/convex-client.js", () => ({ createConvexClient: () => ({ query: mocks.query, close: mocks.close }) }));
vi.mock("../../lib/config/toml.js", () => ({ setProfile: mocks.profile }));
vi.mock("../connect/workflow.js", () => ({ runConnect: mocks.connect, reportSharedRuntimes: mocks.runtimes }));
import { runProjectWorker } from "./worker.js";
import type { runConnect } from "../connect/workflow.js";
import { disableConnectEvents, enableConnectEvents } from "../../lib/connect-events.js";
const config = { convexUrl: "https://example.com", apiKey: "secret-value", projectId: "a", organizationId: "org", profileKey: "a", paths: ["/workspace/a"], projectIdentity: projectIdentity("https://example.com", "org", "a") };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVOY_PROJECT_IDENTITY", config.projectIdentity);
  // Absent on Windows, where the worker runs shared frames through the same code.
  if (process.getuid) vi.spyOn(process, "getuid").mockReturnValue(20001);
  mocks.query.mockResolvedValue({ kind: "organization", organizationId: "org", projectIds: ["a"] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("starts on a framed config, forwards flags, and requests shutdown on EOF", async () => {
  const input = new PassThrough();
  mocks.connect.mockImplementation(async ({ shutdownSignal }) => {
    await new Promise<void>((resolve) => shutdownSignal.addEventListener("abort", () => resolve(), { once: true }));
  });
  const running = runProjectWorker(input);
  const outcome = running.catch((error) => error);
  input.write(JSON.stringify({ ...config, connectionName: "vm-a", force: true }) + "\n");
  try {
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled());
    expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({ connectionName: "vm-a", force: true, nonInteractive: true }));
  } finally { input.end(); await outcome; }
  expect(mocks.connect.mock.calls[0][0].shutdownSignal.aborted).toBe(true);
});

// Closest is the one above, whose service limits no runs.
it("starts a waiting thread for each run the service gives, and returns one it can't use (OS-3392)", async () => {
  const input = new PassThrough(), events: { event: string; phase?: string }[] = [];
  enableConnectEvents(line => events.push(JSON.parse(line)));
  let connected: Parameters<typeof runConnect>[0] | undefined;
  mocks.connect.mockImplementation(async (options) => { connected = options; await new Promise<void>(done => options.shutdownSignal.addEventListener("abort", () => done(), { once: true })); });
  const running = runProjectWorker(input);
  try {
    input.write(JSON.stringify({ ...config, runPermits: true }) + "\n");
    await vi.waitFor(() => expect(connected).toBeDefined());
    const start = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    connected!.permits!.start = start;
    connected!.permits!.ask(2); connected!.permits!.ask(2);
    input.write("RR");
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    connected!.permits!.ask(1);
    expect(connected!.drainSignal!.aborted).toBe(false);
    // In one chunk the drain counts first.
    start.mockImplementation(() => { expect(connected!.drainSignal!.aborted).toBe(true); return false; });
    input.write("RD");
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
    expect(events.filter(({ event }) => event === "permit").map(({ phase }) => phase)).toEqual(["ask", "ask", "return", "ask", "return"]);
    expect(connected).not.toHaveProperty("runPermits");
  } finally { input.end(); await running; disableConnectEvents(); }
});

it("redacts malformed configuration", async () => {
  const input = new PassThrough();
  const result = runProjectWorker(input);
  input.end("not-json secret-value\n");
  await expect(result).rejects.toThrow("Invalid isolated worker configuration");
});

it("identifies scope verification failures without leaking backend error text", async () => {
  mocks.query.mockRejectedValue(new Error("server echoed secret-value"));
  const input = new PassThrough();
  const result = runProjectWorker(input);
  const outcome = result.catch((error: Error) => error);
  input.write(JSON.stringify(config) + "\n");
  // EOF must not be needed to verify startup configuration.
  await vi.waitFor(() => expect(mocks.query).toHaveBeenCalled());
  input.end();
  expect((await outcome as Error).message).toBe("Project scope verification failed. Check the project-scoped API key and backend currentScope query.");
});

it("hands an AWS credential to Codex as its provider, never as managed OpenAI auth (OS-2107)", async () => {
  const input = new PassThrough();
  mocks.connect.mockResolvedValue(undefined);
  const running = runProjectWorker(input);
  input.write(JSON.stringify({ ...config, codexAuth: { mode: "mantle", secret: "aws-token", region: "eu-west-1" } }) + "\n");
  await running;
  const call = mocks.connect.mock.calls[0][0];
  expect(call.codexProvider).toEqual({ provider: "mantle", token: "aws-token", region: "eu-west-1" });
  expect(call.codexAuth).toBeUndefined();
});

it("hands a keyless AWS entry to Codex with no token, and refuses one that lost its secret (OS-2733)", async () => {
  mocks.connect.mockResolvedValue(undefined);
  const start = (codexAuth: object) => {
    const input = new PassThrough();
    const running = runProjectWorker(input);
    input.write(JSON.stringify({ ...config, codexAuth }) + "\n");
    input.end();
    return running;
  };
  await start({ mode: "mantle", region: "eu-west-1", auth: "iam" });
  expect(mocks.connect.mock.calls[0][0].codexProvider).toStrictEqual({ provider: "mantle", region: "eu-west-1" });
  for (const lost of [{ mode: "mantle", region: "eu-west-1" }, { mode: "mantle", secret: "aws-token", region: "eu-west-1", auth: "iam" }])
    await expect(start(lost)).rejects.toThrow("Invalid isolated worker configuration");
});

it("hands a Claude Code credential to the runner only, never to the worker env (OS-2108)", async () => {
  const input = new PassThrough();
  mocks.connect.mockResolvedValue(undefined);
  const running = runProjectWorker(input);
  const claudeAuth = { mode: "bedrock", secret: "aws-token", region: "us-west-2" };
  input.write(JSON.stringify({ ...config, claudeAuth }) + "\n");
  await running;
  expect(mocks.connect.mock.calls[0][0].claudeAuth).toEqual(claudeAuth);
  expect(JSON.stringify(process.env)).not.toContain("aws-token");
});

it("hands extra Claude Code keys to the runner as envs, never to the worker env (OS-2835)", async () => {
  const input = new PassThrough();
  mocks.connect.mockResolvedValue(undefined);
  const running = runProjectWorker(input);
  const claudeKeys = { team: { mode: "mantle", secret: "extra-token", region: "us-east-1" } };
  input.write(JSON.stringify({ ...config, claudeKeys }) + "\n");
  await running;
  expect(mocks.connect.mock.calls[0][0].claudeKeyEnvs).toEqual({ team: expect.objectContaining({ AWS_BEARER_TOKEN_BEDROCK: "extra-token", CLAUDE_CODE_USE_MANTLE: "1" }) });
  expect(mocks.connect.mock.calls[0][0]).not.toHaveProperty("claudeKeys");
  expect(JSON.stringify(process.env)).not.toContain("extra-token");
});

it("hands a Cursor key to the runner only, never to the worker env (OS-2017)", async () => {
  const input = new PassThrough();
  mocks.connect.mockResolvedValue(undefined);
  const running = runProjectWorker(input);
  const cursorAuth = { mode: "managed", secret: "cursor-key" };
  input.write(JSON.stringify({ ...config, cursorAuth }) + "\n");
  await running;
  expect(mocks.connect.mock.calls[0][0].cursorAuth).toEqual(cursorAuth);
  expect(JSON.stringify(process.env)).not.toContain("cursor-key");
});

it("hands OpenCode keys to the runner only, never to the worker env (OS-2018)", async () => {
  const input = new PassThrough();
  mocks.connect.mockResolvedValue(undefined);
  const running = runProjectWorker(input);
  const opencodeAuth = { mode: "managed", keys: { openai: "opencode-openai-key" } };
  input.write(JSON.stringify({ ...config, opencodeAuth }) + "\n");
  await running;
  expect(mocks.connect.mock.calls[0][0].opencodeAuth).toEqual(opencodeAuth);
  expect(JSON.stringify(process.env)).not.toContain("opencode-openai-key");
});

it("runs a shared frame without the Linux boundary or a private profile write, with any key that sees the project", async () => {
  vi.stubEnv("CONVOY_PROJECT_IDENTITY", "");
  mocks.query.mockResolvedValue({ kind: "organization", organizationId: "org", projectIds: [] });
  mocks.connect.mockResolvedValue(undefined);
  const input = new PassThrough();
  const running = runProjectWorker(input);
  input.write(JSON.stringify({ ...config, mode: "shared", serviceInstanceId: "svc" }) + "\n");
  await running;
  expect(mocks.profile).not.toHaveBeenCalled();
  expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({ leaseHolder: "service", serviceInstanceId: "svc", paths: ["/workspace/a"], nonInteractive: true }));
  expect(mocks.connect.mock.calls[0][0]).not.toHaveProperty("mode");
});

it("only reports the runtimes on a detect-only shared frame, and refuses an isolated one (OS-3356)", async () => {
  vi.stubEnv("CONVOY_PROJECT_IDENTITY", "");
  const input = new PassThrough();
  const running = runProjectWorker(input);
  input.write(JSON.stringify({ ...config, mode: "shared", detectOnly: true }) + "\n");
  await running;
  expect(mocks.runtimes).toHaveBeenCalledTimes(1);
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.connect).not.toHaveBeenCalled();

  // A stop ends it while it still looks, so the process can clean up (CR OS-3359 round 4 #9).
  mocks.runtimes.mockReturnValueOnce(new Promise(() => {}));
  const stopped = new PassThrough(), stopping = runProjectWorker(stopped);
  stopped.write(JSON.stringify({ ...config, mode: "shared", detectOnly: true }) + "\n");
  await vi.waitFor(() => expect(mocks.runtimes).toHaveBeenCalledTimes(2));
  stopped.end();
  await stopping;

  vi.stubEnv("CONVOY_PROJECT_IDENTITY", config.projectIdentity);
  const isolated = new PassThrough();
  const refused = runProjectWorker(isolated);
  isolated.write(JSON.stringify({ ...config, detectOnly: true }) + "\n");
  await expect(refused).rejects.toThrow(/Only a shared worker/);
  expect(mocks.runtimes).toHaveBeenCalledTimes(2);
});

it("still requires the Linux boundary and a one-project key for an isolated frame", async () => {
  vi.stubEnv("CONVOY_PROJECT_IDENTITY", "");
  const input = new PassThrough();
  const result = runProjectWorker(input);
  input.write(JSON.stringify(config) + "\n");
  await expect(result).rejects.toThrow("does not match the Linux boundary");
});

it("refuses a shared key that cannot see the project", async () => {
  vi.stubEnv("CONVOY_PROJECT_IDENTITY", "");
  mocks.query.mockResolvedValue({ kind: "organization", organizationId: "other", projectIds: [] });
  const input = new PassThrough();
  const result = runProjectWorker(input);
  input.write(JSON.stringify({ ...config, mode: "shared" }) + "\n");
  await expect(result).rejects.toThrow("Project scope verification failed");
  expect(mocks.connect).not.toHaveBeenCalled();
});

// The shared frame above skips the profile write for another reason: it has no Linux boundary at all.
it("runs a team workspace as its member's identity, with a private profile that holds no worker key, only the agent credential's prefix (OS-2685, OS-2686)", async () => {
  const alice = { kind: "member" as const, userId: "alice" };
  const identity = projectIdentity("https://example.com", "org", "a", alice);
  vi.stubEnv("CONVOY_PROJECT_IDENTITY", identity);
  mocks.connect.mockResolvedValue(undefined);
  const input = new PassThrough();
  const running = runProjectWorker(input);
  input.write(JSON.stringify({ ...config, projectIdentity: identity, executionIdentity: alice }) + "\n");
  await running;
  expect(mocks.profile).toHaveBeenCalledWith(config.profileKey, expect.objectContaining({ api_key: "sk_agent_" }));
  expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({ team: true, apiKey: "secret-value" }));
  // The agent's `convoy` runs the CLI, not this worker again (CR round 2 #1).
  const { cliEntry } = mocks.connect.mock.calls[0][0] as { cliEntry: string };
  expect(cliEntry).toMatch(/bin[\\/]convoy\.ts$/);
  expect(fs.existsSync(cliEntry)).toBe(true);
  expect(mocks.connect.mock.calls[0][0]).not.toHaveProperty("executionIdentity");

  // Without the member, the identity does not match the boundary.
  const other = new PassThrough();
  const refused = runProjectWorker(other);
  other.write(JSON.stringify({ ...config, projectIdentity: identity }) + "\n");
  await expect(refused).rejects.toThrow("does not match the Linux boundary");
});

// EOF ends the worker. An update must also settle a pending lookup with stdin open.
it("drains while offline during scope verification", async () => {
  const input = new PassThrough();
  mocks.query.mockReturnValueOnce(new Promise(() => {}));
  const running = runProjectWorker(input);
  input.write(JSON.stringify(config) + "\n");
  await vi.waitFor(() => expect(mocks.query).toHaveBeenCalled());
  input.write("D");
  await vi.waitFor(() => expect(mocks.close).toHaveBeenCalled());
  await running;
  expect(mocks.connect).not.toHaveBeenCalled();
});

// The mocked offline lookup cannot detect a paused stdin pipe keeping Node alive.
it("exits the offline worker process without waiting for stdin EOF", async () => {
  const child = spawn(process.execPath, ["--import", tsxImport(), fileURLToPath(new URL("./worker.ts", import.meta.url))]);
  const convexUrl = "https://127.0.0.1:9";
  let ready = false;
  child.stdout.on("data", data => {
    if (String(data).includes("worker-ready")) { ready = true; child.stdin.write("D"); }
  });
  child.stderr.resume();
  try {
    child.stdin.write(JSON.stringify({ ...config, convexUrl, mode: "shared", jsonEvents: true,
      projectIdentity: projectIdentity(convexUrl, "org", "a") }) + "\n");
    await vi.waitFor(() => expect(ready).toBe(true), { timeout: 15000 });
    await vi.waitFor(() => expect(child.exitCode).toBe(0), { timeout: 4000 });
  } finally { if (child.exitCode === null) child.kill(); }
}, 25000);
