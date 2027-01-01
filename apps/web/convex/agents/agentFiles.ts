import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { OrgPermission, ProjectPermission } from "../../lib/authz/permissions";
import { getAuthenticatedAccess, getAuthenticatedUser, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject, requireOrgPermission } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { ensure } from "../lib/shared/ensure";
import { getUserById } from "../users/lib/usersRepo";
import { errors } from "./errors";
import { getAgentFileByPath, listAgentFiles } from "./lib/agentFilesRepo";
import { bumpAgentVersion, getAgentById } from "./lib/agentsRepo";
import { noteAgentEdit, planAgentFileRefresh, saveAgentFileEdits, type Author } from "./lib/lifecycle";
import { AGENT_MEMORY_PATH, agentFileByteLength, normalizeAgentFilePath, withHeading } from "./lib/normalize";
import { getReadableAgent, requireActiveOrganization } from "./lib/permissions";
import { getProjectAgentById, patchProjectAgent } from "./lib/projectAgentsRepo";
import {
  agentFileEditResultValidator,
  agentRefreshPlanValidator,
  agentFileEditValidator,
  agentFileSummaryValidator,
  agentFileValidator,
  type AgentFile,
  type AgentFileEdit,
  type AgentFileEditResult,
  type AgentFileOwner,
  type AgentFileSummary,
} from "./lib/validators";

type Ctx = QueryCtx | MutationCtx;

/**
 * The agent a thread runs as, from its signed CLI thread context; never from an argument
 * (docs/specs/agent-files.md#who-can-read-and-write).
 */
async function requireContextAgent(ctx: Ctx, args: { apiKey?: string; attributionToken?: string }) {
  const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const attribution = await verifyThreadContext(args.attributionToken, principal);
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

/** Memory always lists first; a missing row reads as empty. */
async function listFiles(ctx: Ctx, owner: AgentFileOwner): Promise<AgentFileSummary[]> {
  const rows = await listAgentFiles(ctx, owner);
  const summary = (path: string, row: Doc<"agentFiles"> | undefined) => ({
    ...withHeading(path, row?.content ?? ""),
    bytes: agentFileByteLength(row?.content ?? ""),
    updatedAt: row?.updatedAt,
  });
  return [
    summary(AGENT_MEMORY_PATH, rows.find((row) => row.path === AGENT_MEMORY_PATH)),
    ...rows.filter((row) => row.path !== AGENT_MEMORY_PATH).map((row) => summary(row.path, row)),
  ];
}

async function readFile(ctx: Ctx, owner: AgentFileOwner, input: string): Promise<AgentFile> {
  const path = normalizeAgentFilePath(input);
  const row = await getAgentFileByPath(ctx, owner, path);
  if (!row) {
    ensure(path).eq(AGENT_MEMORY_PATH, errors.AGENT_FILE_NOT_FOUND);
    return { path, content: "", bytes: 0 };
  }
  const author = await getUserById(ctx, row.updatedBy);
  return {
    path,
    content: row.content,
    bytes: agentFileByteLength(row.content),
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    updatedByName: author?.name ?? author?.email ?? undefined,
    updatedAttribution: row.updatedAttribution,
  };
}

/**
 * Edits a Project agent's files. Changing a doc the template ships marks the copy edited, as
 * editing `prompt` does (docs/specs/agent-files.md#install-and-refresh).
 */
async function editProjectAgentFiles(
  ctx: MutationCtx,
  projectAgent: Doc<"projectAgents">,
  edits: AgentFileEdit[],
  author: Author
): Promise<AgentFileEditResult> {
  const { result, changedPaths } = await saveAgentFileEdits(ctx, { projectAgentId: projectAgent._id }, edits, author);
  const sourceAgentId = projectAgent.sourceAgentId;
  if (sourceAgentId && !projectAgent.locallyEdited && (await anyTemplateOwned(ctx, sourceAgentId, changedPaths))) {
    await patchProjectAgent(ctx, projectAgent._id, { locallyEdited: true }, author.userId);
  }
  // Its own runs write its memory all the time.
  const isOwn = author.attribution?.kind === "thread" && author.attribution.agent?.projectAgentId === projectAgent._id;
  if (changedPaths.some((path) => !isOwn || path !== AGENT_MEMORY_PATH)) await noteAgentEdit(ctx, projectAgent, author.userId);
  return result;
}

// ponytail: one indexed read per changed path, full rows; a per-file summary table would make it a key lookup.
async function anyTemplateOwned(ctx: MutationCtx, agentId: Id<"agents">, paths: string[]): Promise<boolean> {
  for (const path of paths) {
    if (path !== AGENT_MEMORY_PATH && (await getAgentFileByPath(ctx, { agentId }, path))) return true;
  }
  return false;
}

const projectAgentArgs = { projectAgentId: v.id("projectAgents"), apiKey: v.optional(v.string()) };
const contextArgs = { apiKey: v.optional(v.string()), ...attributionTokenArgs };

// Agent templates: org members read; owners and admins edit. Only people edit them, in settings.

export const listForAgent = query({
  args: { agentId: v.id("agents") },
  returns: v.union(v.array(agentFileSummaryValidator), v.null()),
  handler: async (ctx, args) => {
    const agent = await getReadableAgent(ctx, args.agentId);
    return agent ? listFiles(ctx, { agentId: agent._id }) : null;
  },
});

export const readForAgent = query({
  args: { agentId: v.id("agents"), path: v.string() },
  returns: v.union(agentFileValidator, v.null()),
  handler: async (ctx, args) => {
    const agent = await getReadableAgent(ctx, args.agentId);
    return agent ? readFile(ctx, { agentId: agent._id }, args.path) : null;
  },
});

/** Saving a doc bumps `version`; starting memory never reaches a copy on refresh, so it does not. */
export const editForAgent = mutation({
  args: { agentId: v.id("agents"), edits: v.array(agentFileEditValidator) },
  returns: agentFileEditResultValidator,
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const agent = await ensure(getAgentById(ctx, args.agentId)).notDeleted(errors.AGENT_NOT_FOUND);
    await requireActiveOrganization(ctx, agent.organizationId);
    await requireOrgPermission(ctx, user._id, agent.organizationId, OrgPermission.AGENTS_MANAGE);
    const author = { userId: user._id, attribution: undefined };
    const { result, changedPaths } = await saveAgentFileEdits(ctx, { agentId: agent._id }, args.edits, author);
    if (changedPaths.some((path) => path !== AGENT_MEMORY_PATH)) await bumpAgentVersion(ctx, agent, user._id);
    return result;
  },
});

// Project agents. People: anyone who can view the Project agent reads; AGENTS_MANAGE edits.

export const listForProjectAgent = query({
  args: projectAgentArgs,
  returns: v.union(v.array(agentFileSummaryValidator), v.null()),
  handler: async (ctx, args) => {
    const projectAgent = await requireViewableProjectAgent(ctx, args);
    return projectAgent ? listFiles(ctx, { projectAgentId: projectAgent._id }) : null;
  },
});

export const readForProjectAgent = query({
  args: { ...projectAgentArgs, path: v.string() },
  returns: v.union(agentFileValidator, v.null()),
  handler: async (ctx, args) => {
    const projectAgent = await requireViewableProjectAgent(ctx, args);
    return projectAgent ? readFile(ctx, { projectAgentId: projectAgent._id }, args.path) : null;
  },
});

/** One-shot read for the refresh confirmation; null when the copy has no readable template. */
export const previewRefresh = query({
  args: projectAgentArgs,
  returns: v.union(agentRefreshPlanValidator, v.null()),
  handler: async (ctx, args) => {
    const projectAgent = await requireViewableProjectAgent(ctx, args);
    const agent = projectAgent?.sourceAgentId ? await getReadableAgent(ctx, projectAgent.sourceAgentId) : null;
    return projectAgent && agent ? planAgentFileRefresh(ctx, agent._id, projectAgent._id) : null;
  },
});

export const editForProjectAgent = mutation({
  args: { ...projectAgentArgs, edits: v.array(agentFileEditValidator), ...attributionTokenArgs },
  returns: agentFileEditResultValidator,
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const projectAgent = await ensure(getProjectAgentById(ctx, args.projectAgentId)).notDeleted(errors.PROJECT_AGENT_NOT_FOUND);
    await requireAuthorizedProject(ctx, principal, projectAgent.projectId, ProjectPermission.AGENTS_MANAGE);
    const attribution = await verifyThreadContext(args.attributionToken, principal);
    return editProjectAgentFiles(ctx, projectAgent, args.edits, { userId: user._id, attribution });
  },
});

// The agent: its own files only, named by the thread context.

export const listOwn = query({
  args: contextArgs,
  returns: v.array(agentFileSummaryValidator),
  handler: async (ctx, args) => {
    const { projectAgent } = await requireContextAgent(ctx, args);
    return listFiles(ctx, { projectAgentId: projectAgent._id });
  },
});

export const readOwn = query({
  args: { ...contextArgs, path: v.string() },
  returns: agentFileValidator,
  handler: async (ctx, args) => {
    const { projectAgent } = await requireContextAgent(ctx, args);
    return readFile(ctx, { projectAgentId: projectAgent._id }, args.path);
  },
});

export const editOwn = mutation({
  args: { ...contextArgs, edits: v.array(agentFileEditValidator) },
  returns: agentFileEditResultValidator,
  handler: async (ctx, args) => {
    const { user, projectAgent, attribution } = await requireContextAgent(ctx, args);
    return editProjectAgentFiles(ctx, projectAgent, args.edits, { userId: user._id, attribution });
  },
});
