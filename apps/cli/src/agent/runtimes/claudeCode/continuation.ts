import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { isRecord } from "../../sdk/adapters/adapter-interface.js";

export async function hasClaudeSession(sessionId: string, dir: string): Promise<boolean> {
  if ((await getSessionMessages(sessionId, { dir, limit: 1 })).length) return true;
  if (!/^[a-f0-9-]+$/i.test(sessionId)) return true;

  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  const entries = await readdir(projects, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    try {
      const file = await stat(join(projects, entry.name, `${sessionId}.jsonl`));
      if (file.size > 0) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return false;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function extractClaudeCodeContinuationId(payload: unknown): string | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }

  const direct = stringField(payload, "session_id") ?? stringField(payload, "sessionId");
  if (direct) {
    return direct;
  }

  const message = payload.message;
  if (isRecord(message)) {
    const nested = stringField(message, "session_id") ?? stringField(message, "sessionId");
    if (nested) {
      return nested;
    }
  }

  const result = payload.result;
  if (isRecord(result)) {
    const nested = stringField(result, "session_id") ?? stringField(result, "sessionId");
    if (nested) {
      return nested;
    }
  }

  return undefined;
}
