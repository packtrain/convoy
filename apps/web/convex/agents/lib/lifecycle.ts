import { ConvexError } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Attribution } from "../../lib/contracts/attribution";
import { ensure } from "../../lib/shared/ensure";
import { replaceExactString } from "../../lib/shared/strings";
import { errors } from "../errors";
import { deleteAgentFile, listAgentFiles, upsertAgentFile } from "./agentFilesRepo";
import {
  AGENT_MEMORY_PATH,
  agentFileByteLength,
  ensureAgentFileContent,
  ensureAgentFileFits,
  ensureAgentFileSetFits,
  normalizeAgentFilePath,
} from "./normalize";
import type { AgentFileEdit, AgentFileEditResult, AgentFileOwner, AgentRefreshPlan } from "./validators";

type EditFailure = Extract<AgentFileEditResult, { ok: false }>;
/** `content: null` is a file that does not exist; memory never does, it reads as empty. */
type FileState = { row: Doc<"agentFiles"> | null; content: string | null };
export type Author = { userId: Id<"users">; attribution: Attribution | undefined };

/** Applies one edit to the in-memory set, so a later edit sees an earlier one's result. */
function applyEdit(files: Map<string, FileState>, edit: AgentFileEdit, index: number): EditFailure | null {
  const path = normalizeAgentFilePath(edit.path);
  const file = files.get(path) ?? { row: null, content: path === AGENT_MEMORY_PATH ? "" : null };
  files.set(path, file);

  if (edit.op === "write") {
    file.content = edit.content;
    return null;
  }
  if (edit.op === "append") {
    const content = file.content ?? "";
    file.content = content === "" || content.endsWith("\n") ? content + edit.content : `${content}\n${edit.content}`;
    return null;
  }

  const content = file.content;
  if (content === null) throw new ConvexError(errors.AGENT_FILE_NOT_FOUND);
  if (edit.op === "replace") {
    ensure(edit.oldString).notEq("", errors.AGENT_FILE_OLD_STRING_REQUIRED);
    const growth = agentFileByteLength(edit.newString) - agentFileByteLength(edit.oldString);
    const result = replaceExactString(content, edit, (occurrences) => ensureAgentFileFits(path, agentFileByteLength(content) + occurrences * growth));
    if (!("content" in result)) return { ok: false, index, ...result };
    file.content = result.content;
    return null;
  }

  ensure(path).notEq(AGENT_MEMORY_PATH, errors.AGENT_MEMORY_PATH_FIXED);
  if (edit.op === "move") {
    const newPath = normalizeAgentFilePath(edit.newPath);
    if (newPath === path) return null;
    ensure(newPath).notEq(AGENT_MEMORY_PATH, errors.AGENT_MEMORY_PATH_FIXED);
    // Every stored row is in the set, so an absent path is free; one deleted earlier in the batch keeps its row.
    const target = files.get(newPath);
    ensure(target?.content == null).isTrue(errors.AGENT_FILE_PATH_TAKEN);
    files.set(newPath, { row: target?.row ?? null, content });
  }
  file.content = null;
  return null;
}

/**
 * One ordered batch against the owner's whole stored set, saved whole or not at all
 * (docs/specs/agent-files.md#editing). Returns the paths whose content changed.
 */
export async function saveAgentFileEdits(
  ctx: MutationCtx,
  owner: AgentFileOwner,
  edits: AgentFileEdit[],
  author: Author
): Promise<{ result: AgentFileEditResult; changedPaths: string[] }> {
  const rows = await listAgentFiles(ctx, owner);
  const files = new Map<string, FileState>(rows.map((row) => [row.path, { row, content: row.content }]));
  for (const [index, edit] of edits.entries()) {
    const failure = applyEdit(files, edit, index);
    if (failure) return { result: failure, changedPaths: [] };
  }

  const kept = [...files].flatMap(([path, file]) => (file.content === null ? [] : [{ path, content: file.content }]));
  for (const file of kept) ensureAgentFileContent(file.path, file.content);
  ensureAgentFileSetFits(kept);

  const changedPaths: string[] = [];
  for (const [path, file] of files) {
    if (file.content === null) {
      if (file.row) {
        await deleteAgentFile(ctx, file.row);
        changedPaths.push(path);
      }
      continue;
    }
    if (file.content === (file.row?.content ?? (path === AGENT_MEMORY_PATH ? "" : null))) continue;
    await upsertAgentFile(ctx, file.row, owner, {
      path,
      content: file.content,
      updatedBy: author.userId,
      updatedAttribution: author.attribution,
    });
    changedPaths.push(path);
  }
  return { result: { ok: true }, changedPaths };
}

/**
 * Copies `source`'s files onto a Project agent through the same set check
 * (docs/specs/agent-files.md#install-and-refresh). Memory only on install; docs only the copy has are kept.
 */
export async function copyAgentFiles(
  ctx: MutationCtx,
  source: AgentFileOwner,
  projectAgentId: Id<"projectAgents">,
  userId: Id<"users">,
  { withMemory }: { withMemory: boolean }
): Promise<void> {
  const rows = await listAgentFiles(ctx, source);
  const sourceByPath = new Map(rows.map((row) => [row.path, row]));
  // Rows refresh adopts are recreated, so `planAgentFileRefresh` no longer reads them as local work.
  for (const row of await listAgentFiles(ctx, { projectAgentId })) {
    const shipped = sourceByPath.get(row.path);
    if (shipped && row.path !== AGENT_MEMORY_PATH && isUnbacked(row, shipped)) await deleteAgentFile(ctx, row);
  }
  const edits = rows
    .filter((row) => withMemory || row.path !== AGENT_MEMORY_PATH)
    .map((row): AgentFileEdit => ({ op: "write", path: row.path, content: row.content }));
  await saveAgentFileEdits(ctx, { projectAgentId }, edits, { userId, attribution: undefined });
}

/**
 * What a refresh changes on a copy: template-owned files whose content differs, template docs the copy
 * lacks, and among the replaced, those the project wrote itself (docs/specs/agent-files.md#install-and-refresh).
 */
export async function planAgentFileRefresh(
  ctx: QueryCtx | MutationCtx,
  agentId: Id<"agents">,
  projectAgentId: Id<"projectAgents">
): Promise<AgentRefreshPlan> {
  const [template, copy] = await Promise.all([listAgentFiles(ctx, { agentId }), listAgentFiles(ctx, { projectAgentId })]);
  const copyByPath = new Map(copy.map((row) => [row.path, row]));
  const plan: AgentRefreshPlan = { replaced: [], added: [], local: [] };
  for (const shipped of template) {
    if (shipped.path === AGENT_MEMORY_PATH) continue;
    const existing = copyByPath.get(shipped.path);
    if (!existing) plan.added.push(shipped.path);
    else if (existing.content !== shipped.content) {
      plan.replaced.push(shipped.path);
      if (isUnbacked(existing, shipped)) plan.local.push(shipped.path);
    }
  }
  return plan;
}

/** A copy row older than the template's was not copied from it: the project wrote it. */
function isUnbacked(copyRow: Doc<"agentFiles">, templateRow: Doc<"agentFiles">): boolean {
  return copyRow._creationTime < templateRow._creationTime;
}

/** Tells the automations that use the agent that what it's told changed. */
export async function noteAgentEdit(ctx: MutationCtx, { _id: id, projectId, name }: Doc<"projectAgents">, by: Id<"users">): Promise<void> {
  await ctx.runMutation(internal.automations.core.noteEdit, { projectId, by, id, change: { kind: "agent", name } });
}
