import { api } from "../../convex/_generated/api.js";
import type { ConvoyClient } from "../../lib/config/convex-client.js";
import { isProjectCheckout } from "../../lib/git/index.js";
import { createScriptRunner } from "./script-runner.js";

type Claim = { path: string; parentPath?: string; script: string; checkTimeoutSeconds?: number; env: Record<string, string> };

export function createPrecheckProcessor(client: ConvoyClient, sessionId: string, canRun: () => boolean = () => true, folders: readonly string[] = [], onClaimFailed: () => void = () => {}) {
  const queued = new Set<string>();
  let running: Promise<void> | undefined;
  let draining = false;
  let stopped = false;
  let active: ReturnType<typeof createScriptRunner> | undefined;

  async function execute(opId: string, claim: Claim) {
    active = createScriptRunner();
    try {
      const execution = active.execute(claim.path, "", {
        cliType: "claude-code", threadId: opId,
        scriptRequest: { script: claim.script, timeoutMs: (claim.checkTimeoutSeconds ?? 60) * 1000, env: claim.env },
      });
      let next = await execution.next();
      while (!next.done) next = await execution.next();
      const result = next.value.scriptResult;
      if (!result || stopped) return { error: "stopped" };
      return result.timedOut ? { error: "timeout" } : { exitCode: result.exitCode };
    } catch {
      return { error: stopped ? "stopped" : "bash" };
    } finally {
      active = undefined;
    }
  }

  async function drain() {
    for (const opId of queued) {
      if (stopped || !canRun()) break;
      const args = { opId, sessionId };
      try {
        const claim: Claim | null = await client.mutation(api.cli.prechecks.claim, args).catch((error: unknown) => { onClaimFailed(); throw error; });
        if (!claim) continue;
        // The folder may have gone away while the claim was on its way, and a checkout in or beside it may be someone else's now.
        // One that can't be read is not run either.
        const ours = await isProjectCheckout(folders, claim.path, claim.parentPath).catch(() => false);
        const result = stopped || !canRun() ? { error: "stopped" } : ours ? await execute(opId, claim) : { error: "moved" };
        await client.mutation(api.cli.prechecks.complete, { ...args, ...result });
      } catch {
        console.error("[Precheck] Could not claim or report the check. See run history for its status.");
      } finally {
        queued.delete(opId);
      }
    }
    running = undefined;
  }

  return {
    enqueue(ops: { _id: string }[]) {
      if (stopped || draining || !ops.length) return;
      for (const op of ops) queued.add(op._id);
      running ??= drain();
    },
    async drain() {
      draining = true;
      queued.clear();
      await running;
    },
    async stop() {
      stopped = true;
      queued.clear();
      await active?.shutdown();
    },
  };
}
