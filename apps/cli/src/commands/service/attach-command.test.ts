import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ open: vi.fn(), request: vi.fn(), close: vi.fn(), delays: [] as number[] }));
vi.mock("./client.js", () => ({ serviceEndpoint: () => "/test", ServiceClient: { open: mocks.open } }));
vi.mock("./paths.js", () => ({ servicePaths: () => ({ socket: "/test" }) }));
import { addServiceClients, attachCommand } from "./attach.js";
import { ServiceEndpointError, ServiceTransportError } from "./errors.js";
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); process.exitCode = undefined; mocks.open.mockReset(); mocks.request.mockReset(); mocks.delays.length = 0; });
it("reports a readable invalid page size before connecting", async () => {
  const command = new Command("service");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  command.exitOverride(); command.configureOutput({ writeErr: text => console.error(text) }); addServiceClients(command);
  await command.parseAsync(["runs", "list", "--profile", "a", "--limit", "abc"], { from: "user" }).catch(() => {});
  expect(error.mock.calls.flat().join(" ")).toContain("Page size must be an integer from 1 to 50");
  expect(mocks.open).not.toHaveBeenCalled();
});
it("backs off idle follow polls while fetching available pages immediately", async () => {
  const command = new Command("service"); addServiceClients(command);
  mocks.open.mockResolvedValue({ request: mocks.request, close: mocks.close });
  mocks.request.mockResolvedValueOnce({ result: { page: [], cursor: -1, hasMore: false, run: { status: "streaming" } } })
    .mockResolvedValueOnce({ result: { page: [], cursor: -1, hasMore: false, run: { status: "streaming" } } })
    .mockResolvedValueOnce({ result: { page: [], cursor: -1, hasMore: false, run: { status: "completed" } } });
  vi.useFakeTimers();
  const original = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number) => { mocks.delays.push(ms); return original(callback, ms); }) as typeof setTimeout);
  const running = command.parseAsync(["runs", "logs", "thread", "--profile", "a", "--message", "message", "--follow"], { from: "user" });
  await vi.runAllTimersAsync(); await running;
  expect(mocks.delays).toEqual([1000, 2000]);
});

it("stops instead of retrying when the transport fails before the first connection", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.open.mockRejectedValue(new ServiceTransportError("SSH to vm failed: Host key verification failed."));
  const running = attachCommand.parseAsync([], { from: "user" });
  await new Promise(resolve => setTimeout(resolve, 1500));
  process.emit("SIGINT"); await running;
  expect(mocks.open).toHaveBeenCalledOnce(); expect(process.exitCode).toBe(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Host key verification failed."));
});

// CR1 #11: the restart advice must reach the user, not turn into "Service unavailable" retries.
it("stops with the message when the service endpoint is invalid or fails authentication", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.open.mockRejectedValue(new ServiceEndpointError("The service pipe failed authentication, so nothing was sent to it."));
  const running = attachCommand.parseAsync([], { from: "user" });
  await new Promise(resolve => setTimeout(resolve, 1500));
  process.emit("SIGINT"); await running;
  expect(mocks.open).toHaveBeenCalledOnce(); expect(process.exitCode).toBe(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("failed authentication"));
});

// CR1 #12: the bridge is a Linux target's end of the SSH transport; Windows is never a Convoy SSH target.
it("refuses the bridge on Windows", async () => {
  const { stubPlatform } = await import("../../__tests__/test-helpers.js");
  stubPlatform("win32");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const command = new Command("service"); addServiceClients(command);
  await command.parseAsync(["bridge"], { from: "user" });
  expect(process.exitCode).toBe(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Linux"));
});

// CR2 #9: Ctrl+C while a connection or handshake is pending ends it, not its 10 s or 40 s timeout.
it("aborts a pending open on Ctrl+C", async () => {
  let signal: AbortSignal | undefined;
  mocks.open.mockImplementation((_endpoint: unknown, abort: AbortSignal) => { signal = abort; return new Promise((_, reject) => abort.addEventListener("abort", () => reject(new Error("Service client detached.")))); });
  const running = attachCommand.parseAsync([], { from: "user" });
  await vi.waitFor(() => expect(signal).toBeDefined());
  process.emit("SIGINT"); await running;
  expect(signal?.aborted).toBe(true);
  expect(mocks.open).toHaveBeenCalledOnce();
});
