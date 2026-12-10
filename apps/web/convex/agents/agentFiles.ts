import { v } from "convex/values";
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
import { getProjectAgentFileByPath, upsertProjectAgentFile } from "./lib/agentFilesRepo";
import { AGENT_FILE_PATHS, agentFileByteLength, ensureAgentFileContent, ensureAgentFileFits, normalizeAgentFilePath, type AgentFilePath } from "./lib/normalize";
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

/** Soul and memory always list; a missing row reads as empty. */
async function listFiles(ctx: Ctx, projectAgent: Doc<"projectAgents">): Promise<AgentFileSummary[]> {
  return Promise.all(
    AGENT_FILE_PATHS.map(async (path) => {
      const row = await getProjectAgentFileByPath(ctx, projectAgent._id, path);
      return { path, bytes: agentFileByteLength(row?.content ?? ""), updatedAt: row?.updatedAt };
    })
  );
}

async function readFile(ctx: Ctx, projectAgent: Doc<"projectAgents">, input: string): Promise<AgentFile> {
  const path = normalizeAgentFilePath(input);
  const row = await getProjectAgentFileByPath(ctx, projectAgent._id, path);
  if (!row) return { path, content: "", bytes: 0 };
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

function applyEdit(path: AgentFilePath, content: string, edit: AgentFileEdit, index: number): string | EditFailure {
  if (edit.op === "write") return edit.content;
  if (edit.op === "append") return content === "" || content.endsWith("\n") ? content + edit.content : `${content}\n${edit.content}`;

  ensure(edit.oldString).notEq("", errors.AGENT_FILE_OLD_STRING_REQUIRED);
  const growth = agentFileByteLength(edit.newString) - agentFileByteLength(edit.oldString);
  const result = replaceExactString(content, edit, (occurrences) => ensureAgentFileFits(path, agentFileByteLength(content) + occurrences * growth));
  return "content" in result ? result.content : { ok: false, index, ...result };
}

/** One ordered batch, saved whole or not at all (docs/specs/agent-files.md#editing). */
async function saveEdits(
  ctx: MutationCtx,
  projectAgentId: Id<"projectAgents">,
  edits: AgentFileEdit[],
  author: { userId: Id<"users">; attribution: Attribution | undefined }
): Promise<AgentFileEditResult> {
  const files = new Map<AgentFilePath, { row: Doc<"agentFiles"> | null; content: string }>();
  for (const [index, edit] of edits.entries()) {
    const path = normalizeAgentFilePath(edit.path);
    let file = files.get(path);
    if (!file) {
      const row = await getProjectAgentFileByPath(ctx, projectAgentId, path);
      file = { row, content: row?.content ?? "" };
      files.set(path, file);
    }
    const next = applyEdit(path, file.content, edit, index);
    if (typeof next !== "string") return next;
    file.content = next;
  }

  for (const [path, file] of files) {
    ensureAgentFileContent(path, file.content);
    if (file.content === (file.row?.content ?? "")) continue;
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
