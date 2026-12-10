import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { ProjectPermission } from "../../lib/authz/permissions";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import type { Attribution } from "../lib/contracts/attribution";
import { ensure } from "../lib/shared/ensure";
import { replaceExactString } from "../lib/shared/strings";
import { getUserById } from "../users/lib/usersRepo";
import { errors } from "./errors";
import { deleteProjectAgentFile, getProjectAgentFileByPath, listProjectAgentFiles, upsertProjectAgentFile } from "./lib/agentFilesRepo";
import {
  AGENT_FILE_PATHS,
  agentFileByteLength,
  ensureAgentFileContent,
  ensureAgentFileFits,
  ensureAgentFileSetFits,
  isReservedAgentFilePath,
  normalizeAgentFilePath,
  withHeading,
} from "./lib/normalize";
import { getProjectAgentById } from "./lib/projectAgentsRepo";
import {
  agentFileEditResultValidator,
  agentFileEditValidator,
  agentFileSummaryValidator,
  agentFileValidator,
  type AgentFile,
  type AgentFileEdit,
  type AgentFileEditResult,
  type AgentFileSummary,
} from "./lib/validators";

type Ctx = QueryCtx | MutationCtx;

/**
 * The agent a thread runs as, from its signed CLI thread context; never from an argument
 * (docs/specs/agent-files.md#who-can-read-and-write).
 */
async function requireContextAgent(ctx: Ctx, args: { apiKey?: string; attributionToken?: string }) {
  const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const attribution = await verifyThreadContext(args.attributionToken, user._id);
  const agent = await ensure(attribution?.kind === "thread" ? attribution.agent : undefined).notNull(errors.AGENT_FILES_NEED_AGENT_THREAD);
  const projectAgent = await ensure(getProjectAgentById(ctx, agent.projectAgentId)).notDeleted(errors.PROJECT_AGENT_NOT_FOUND);
  await requireAuthorizedProject(ctx, principal, projectAgent.projectId, ProjectPermission.CLI_THREAD);
  return { user, projectAgent, attribution };
}

async function requireViewableProjectAgent(ctx: Ctx, args: { projectAgentId: Id<"projectAgents">; apiKey?: string }) {
  const access = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
  const projectAgent = access ? await getProjectAgentById(ctx, args.projectAgentId) : null;
  if (!access || !projectAgent || projectAgent.isDeleted) return null;
  return (await authorizeProjectAccess(ctx, access.principal, projectAgent.projectId, ProjectPermission.PROJECT_VIEW)) ? projectAgent : null;
}

/** Soul and memory always list first; a missing row reads as empty. */
async function listFiles(ctx: Ctx, projectAgent: Doc<"projectAgents">): Promise<AgentFileSummary[]> {
  const rows = await listProjectAgentFiles(ctx, projectAgent._id);
  const summary = (path: string, row: Doc<"agentFiles"> | undefined) => ({
    ...withHeading(path, row?.content ?? ""),
    bytes: agentFileByteLength(row?.content ?? ""),
    updatedAt: row?.updatedAt,
  });
  return [
    ...AGENT_FILE_PATHS.map((path) => summary(path, rows.find((row) => row.path === path))),
    ...rows.filter((row) => !isReservedAgentFilePath(row.path)).map((row) => summary(row.path, row)),
  ];
}

async function readFile(ctx: Ctx, projectAgent: Doc<"projectAgents">, input: string): Promise<AgentFile> {
  const path = normalizeAgentFilePath(input);
  const row = await getProjectAgentFileByPath(ctx, projectAgent._id, path);
  if (!row) {
    ensure(isReservedAgentFilePath(path)).isTrue(errors.AGENT_FILE_NOT_FOUND);
    return { path, content: "", bytes: 0 };
  }
  const author = await getUserById(ctx, row.updatedBy);
  return {
    path,
    content: row.content,
    bytes: agentFileByteLength(row.content),
    updatedAt: row.updatedAt,
    updatedByName: author?.name ?? author?.email ?? undefined,
    updatedAttribution: row.updatedAttribution,
  };
}

type EditFailure = Extract<AgentFileEditResult, { ok: false }>;
/** `content: null` is a file that does not exist; soul and memory never do, they read as empty. */
type FileState = { row: Doc<"agentFiles"> | null; content: string | null };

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

/** One ordered batch against the whole stored set, saved whole or not at all (docs/specs/agent-files.md#editing). */
async function saveEdits(
  ctx: MutationCtx,
  projectAgentId: Id<"projectAgents">,
  edits: AgentFileEdit[],
  author: { userId: Id<"users">; attribution: Attribution | undefined }
): Promise<AgentFileEditResult> {
  const rows = await listProjectAgentFiles(ctx, projectAgentId);
  const files = new Map<string, FileState>(rows.map((row) => [row.path, { row, content: row.content }]));
  for (const [index, edit] of edits.entries()) {
    const failure = applyEdit(files, edit, index);
    if (failure) return failure;
  }

  const kept = [...files].flatMap(([path, file]) => (file.content === null ? [] : [{ path, content: file.content }]));
  for (const file of kept) ensureAgentFileContent(file.path, file.content);
  ensureAgentFileSetFits(kept);

  for (const [path, file] of files) {
    if (file.content === null) {
      if (file.row) await deleteProjectAgentFile(ctx, file.row);
      continue;
    }
    if (file.content === (file.row?.content ?? (isReservedAgentFilePath(path) ? "" : null))) continue;
    await upsertProjectAgentFile(ctx, file.row, {
      projectAgentId,
      path,
      content: file.content,
      updatedBy: author.userId,
      updatedAttribution: author.attribution,
    });
  }
  return { ok: true };
}

const projectAgentArgs = { projectAgentId: v.id("projectAgents"), apiKey: v.optional(v.string()) };
const contextArgs = { apiKey: v.optional(v.string()), ...attributionTokenArgs };

// People: anyone who can view the Project agent reads; AGENTS_MANAGE edits.

export const listForProjectAgent = query({
  args: projectAgentArgs,
  returns: v.union(v.array(agentFileSummaryValidator), v.null()),
  handler: async (ctx, args) => {
    const projectAgent = await requireViewableProjectAgent(ctx, args);
    return projectAgent ? listFiles(ctx, projectAgent) : null;
  },
});

export const readForProjectAgent = query({
  args: { ...projectAgentArgs, path: v.string() },
  returns: v.union(agentFileValidator, v.null()),
  handler: async (ctx, args) => {
    const projectAgent = await requireViewableProjectAgent(ctx, args);
    return projectAgent ? readFile(ctx, projectAgent, args.path) : null;
  },
});

export const editForProjectAgent = mutation({
  args: { ...projectAgentArgs, edits: v.array(agentFileEditValidator), ...attributionTokenArgs },
  returns: agentFileEditResultValidator,
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const projectAgent = await ensure(getProjectAgentById(ctx, args.projectAgentId)).notDeleted(errors.PROJECT_AGENT_NOT_FOUND);
    await requireAuthorizedProject(ctx, principal, projectAgent.projectId, ProjectPermission.AGENTS_MANAGE);
    const attribution = await verifyThreadContext(args.attributionToken, user._id);
    return saveEdits(ctx, projectAgent._id, args.edits, { userId: user._id, attribution });
  },
});

// The agent: its own files only, named by the thread context.

export const listOwn = query({
  args: contextArgs,
  returns: v.array(agentFileSummaryValidator),
  handler: async (ctx, args) => {
    const { projectAgent } = await requireContextAgent(ctx, args);
    return listFiles(ctx, projectAgent);
  },
});

export const readOwn = query({
  args: { ...contextArgs, path: v.string() },
  returns: agentFileValidator,
  handler: async (ctx, args) => {
    const { projectAgent } = await requireContextAgent(ctx, args);
    return readFile(ctx, projectAgent, args.path);
  },
});

export const editOwn = mutation({
  args: { ...contextArgs, edits: v.array(agentFileEditValidator) },
  returns: agentFileEditResultValidator,
  handler: async (ctx, args) => {
    const { user, projectAgent, attribution } = await requireContextAgent(ctx, args);
    return saveEdits(ctx, projectAgent._id, args.edits, { userId: user._id, attribution });
  },
});
