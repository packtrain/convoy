import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Attribution } from "../../lib/contracts/attribution";
import { ensure } from "../../lib/shared/ensure";
import { replaceExactString } from "../../lib/shared/strings";
import { errors } from "../errors";
import { deleteAgentFile, listAgentFiles, upsertAgentFile } from "./agentFilesRepo";
import {
  AGENT_MEMORY_PATH,
  AGENT_SOUL_PATH,
  agentFileByteLength,
  ensureAgentFileContent,
  ensureAgentFileFits,
  ensureAgentFileSetFits,
  isReservedAgentFilePath,
  normalizeAgentFilePath,
} from "./normalize";
import type { AgentFileEdit, AgentFileEditResult, AgentFileOwner, AgentRefreshPlan } from "./validators";

type EditFailure = Extract<AgentFileEditResult, { ok: false }>;
/** `content: null` is a file that does not exist; soul and memory never do, they read as empty. */
type FileState = { row: Doc<"agentFiles"> | null; content: string | null };
export type Author = { userId: Id<"users">; attribution: Attribution | undefined };

/** Applies one edit to the in-memory set, so a later edit sees an earlier one's result. */
function applyEdit(files: Map<string, FileState>, edit: AgentFileEdit, index: number): EditFailure | null {
  const path = normalizeAgentFilePath(edit.path);
  const file = files.get(path) ?? { row: null, content: isReservedAgentFilePath(path) ? "" : null };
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

  ensure(isReservedAgentFilePath(path)).eq(false, errors.AGENT_FILE_RESERVED);
  if (edit.op === "move") {
    const newPath = normalizeAgentFilePath(edit.newPath);
    if (newPath === path) return null;
    ensure(isReservedAgentFilePath(newPath)).eq(false, errors.AGENT_FILE_RESERVED);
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
    if (file.content === (file.row?.content ?? (isReservedAgentFilePath(path) ? "" : null))) continue;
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
 * (docs/specs/agent-files.md#install-and-refresh). Memory only on install; `SOUL.md` is always
 * written, so a refresh clears a soul the template dropped. Docs only the copy has are kept.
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
    const owned = row.path === AGENT_SOUL_PATH || (sourceByPath.has(row.path) && row.path !== AGENT_MEMORY_PATH);
    if (owned && isUnbacked(row, sourceByPath.get(row.path))) await deleteAgentFile(ctx, row);
  }
  const edits: AgentFileEdit[] = [
    { op: "write", path: AGENT_SOUL_PATH, content: rows.find((row) => row.path === AGENT_SOUL_PATH)?.content ?? "" },
    ...rows
      .filter((row) => row.path !== AGENT_SOUL_PATH && (withMemory || row.path !== AGENT_MEMORY_PATH))
      .map((row): AgentFileEdit => ({ op: "write", path: row.path, content: row.content })),
  ];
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
  const templateByPath = new Map(template.map((row) => [row.path, row]));
  const copyByPath = new Map(copy.map((row) => [row.path, row]));
  const paths = [AGENT_SOUL_PATH, ...template.filter((row) => !isReservedAgentFilePath(row.path)).map((row) => row.path)];
  const plan: AgentRefreshPlan = { replaced: [], added: [], local: [] };
  for (const path of paths) {
    const shipped = templateByPath.get(path);
    const existing = copyByPath.get(path);
    if (!existing) {
      if (shipped && path !== AGENT_SOUL_PATH) plan.added.push(path);
      else if (shipped?.content) plan.replaced.push(path);
      continue;
    }
    if (existing.content === (shipped?.content ?? "")) continue;
    plan.replaced.push(path);
    if (isUnbacked(existing, shipped)) plan.local.push(path);
  }
  return plan;
}

/** A copy row older than the template's, or with none behind it, was not copied from it: the project wrote it. */
function isUnbacked(copyRow: Doc<"agentFiles">, templateRow: Doc<"agentFiles"> | undefined): boolean {
  return !templateRow || copyRow._creationTime < templateRow._creationTime;
}
