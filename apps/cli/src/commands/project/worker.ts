import { exitAfterFlush, RunPermits } from "../../lib/connect-events.js";
import { getCliVersion } from "../../lib/version.js";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Readable } from "node:stream";
import { api } from "../../convex/_generated/api.js";
import { createConvexClient } from "../../lib/config/convex-client.js";
import { setProfile } from "../../lib/config/toml.js";
import { AGENT_CREDENTIAL_PREFIX } from "../../lib/constants.js";

/** The `convoy` binary beside this worker, `.js` built or `.ts` from source: the agent's `convoy` must not re-run the worker. */
const CLI_ENTRY = fileURLToPath(new URL(`../../../bin/convoy${extname(fileURLToPath(import.meta.url))}`, import.meta.url));
import { reportSharedRuntimes, runConnect } from "../connect/workflow.js";
import { connectAuth } from "../../lib/config/credentials/resolution.js";
import { projectIdentity, requireProjectScope, requireVisibleProject, workerConfigSchema, type WorkerConfig } from "./validators.js";

export async function runProjectWorker(inputStream: Readable = process.stdin): Promise<void> {
  const shutdown = new AbortController();
  const drain = new AbortController();
  let permits: RunPermits | undefined;
  /** "D" is the drain byte, each "R" a run. */
  const control = (chunk: Buffer) => {
    if (chunk.includes("D")) drain.abort();
    for (const byte of chunk) if (byte === 82) permits?.grant();
  };
  const onEnd = () => shutdown.abort();
  inputStream.once("end", onEnd);
  inputStream.once("error", onEnd);
  try {
    let config: WorkerConfig;
    try {
      const frame = await new Promise<string>((resolve, reject) => {
        let buffer = Buffer.alloc(0);
        const fail = () => { cleanup(); reject(new Error("Invalid isolated worker configuration.")); };
        const data = (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
          if (buffer.length > 65536) return fail();
          const newline = buffer.indexOf(10);
          if (newline < 0) return;
          cleanup();
          // The drain byte can arrive in the same read as the configuration.
          control(buffer.subarray(newline + 1));
          inputStream.on("data", control);
          resolve(buffer.subarray(0, newline).toString("utf8"));
        };
        const cleanup = () => {
          inputStream.off("data", data);
          inputStream.off("end", fail);
          inputStream.off("error", fail);
        };
        inputStream.on("data", data);
        inputStream.once("end", fail);
        inputStream.once("error", fail);
      });
      config = workerConfigSchema.parse(JSON.parse(frame));
    } catch {
      throw new Error("Invalid isolated worker configuration. Reinstall matching CLI and launcher versions.");
    }
    if (config.jsonEvents) process.stdout.write(JSON.stringify({ v: 1, event: "worker-ready", version: getCliVersion() }) + "\n");
    if (shutdown.signal.aborted || drain.signal.aborted) return;
    // A shared worker runs as this account, so there is no Linux boundary to match. Spec: docs/specs/cli-shared-environments.md#execution
    const shared = config.mode === "shared";
    if (process.getuid?.() === 0 || (!shared && config.projectIdentity !== process.env.CONVOY_PROJECT_IDENTITY) ||
        projectIdentity(config.convexUrl, config.organizationId, config.projectId, config.executionIdentity) !== config.projectIdentity) {
      throw new Error("Project identity does not match the Linux boundary.");
    }
    if (config.detectOnly) {
      if (!shared) throw new Error("Only a shared worker detects runtimes without a session.");
      // The process exits after this, and its exit hooks end what detection started.
      const stopped = new Promise<void>((resolve) => shutdown.signal.addEventListener("abort", () => resolve(), { once: true }));
      await Promise.race([reportSharedRuntimes(connectAuth(config)), stopped]);
      return;
    }
    try {
      const client = createConvexClient({ url: config.convexUrl, apiKey: config.apiKey });
      const canceled = new Promise<undefined>(resolve => drain.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      try {
        const scope = await Promise.race([client.query(api.apiKeys.core.currentScope, {}), canceled]);
        if (drain.signal.aborted) return;
        (shared ? requireVisibleProject : requireProjectScope)(scope, config.organizationId, config.projectId);
      } finally {
        // An offline WebSocket can stall close too. No session exists at this point.
        await Promise.race([client.close(), canceled]);
      }
    } catch {
      throw new Error("Project scope verification failed. Check the project-scoped API key and backend currentScope query.");
    }
    if (shutdown.signal.aborted || drain.signal.aborted) return;
    if (!shared) {
      try {
        setProfile(config.profileKey, {
          // A Space's agent never gets the worker key, which runs the bridge (docs/specs/cli-team-environments.md#agent-access-to-convoy).
          name: config.profileKey, url: config.convexUrl, api_key: config.executionIdentity ? AGENT_CREDENTIAL_PREFIX : config.apiKey,
          project_id: config.projectId, paths: config.paths,
        });
      } catch {
        throw new Error("Cannot save the private project profile. Check private HOME permissions and config.toml.");
      }
    }
    try {
      const { mode: _mode, detectOnly: _detectOnly, runPermits, executionIdentity, ...rest } = config;
      if (runPermits) permits = new RunPermits();
      await runConnect({
        ...connectAuth(rest), ...(executionIdentity && { team: true }), ...(executionIdentity?.kind === "project" && { projectRun: true }), cliEntry: CLI_ENTRY, permits,
        drainSignal: drain.signal, onDrained: onEnd,
        nonInteractive: true, shutdownSignal: shutdown.signal, ...(shared ? { leaseHolder: "service" as const } : {}),
      });
    } catch {
      throw new Error("Isolated worker connection failed. See the preceding connection diagnostic.");
    }
  } finally {
    inputStream.off("end", onEnd);
    inputStream.off("error", onEnd);
    inputStream.off("data", control);
    inputStream.pause();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runProjectWorker().then(() => exitAfterFlush(0), (error: unknown) => {
  console.error(error instanceof Error ? error.message : "Isolated worker failed.");
  process.stdin.destroy();
  process.exitCode = 1;
});
