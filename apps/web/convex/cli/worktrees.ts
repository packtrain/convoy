import {
  cliWorktreeCleanupReasonValidator,
  cliWorktreeLastCommitValidator,
  isWorktreeParent,
  oversizedWorktreeValidator,
  toWorktreeCleanup,
  type CliProfilePathEntry,
  type CliThreadWorktree,
  type CliWorktreeCleanupReason,
  type EnvironmentWorktreeCleanup,
} from "../lib/contracts/validators";
import { mutation, query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { ConvexError, v } from "convex/values";
import { getAuthenticatedAccess, BRIDGE } from "../lib/access/auth";
import { requireAuthorizedProject, requireProjectRunGrant } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { ensure } from "../lib/shared/ensure";
import { errors } from "./errors";
import { getCliProfileById, mergeWorktreeEntries, setOversizedWorktrees, setProfilePaths, setProfilePathsIfChanged, upsertWorktreePathEntry } from "./lib/cliProfilesRepo";
import { getThreadById, listThreadsByProfilePath, listThreadsClaimedBySession, repointThreadPath } from "./threads/lib/cliThreadsRepo";
import { requireRunSession, requireSessionOwnership, requireThreadClaimedBySession } from "./lib/permissions";
import { failMovedWorktreeOps } from "./lib/cliWorktreeOpsRepo";
import { cliExecutionWorkspaceValidator, isDesktopProfile, toExecutionWorkspace } from "./lib/validators";
import { isContainerThread, isThreadDone } from "./lib/watchStatus";
import { assertThreadClaimedBySession, isPathInUse } from "./lib/claims";
import { getEnvironmentById, listActiveProfilesByEnvironment } from "./lib/environmentsRepo";
import {
  WORKTREE_CLEANUP_DISK_FREE_PERCENT,
  WORKTREE_CLEANUP_DONE_DELAY_MS,
  WORKTREE_CLEANUP_MAX_THREADS,
  WORKTREE_CLEANUP_MIN_IDLE_MS,
  WORKTREE_CLEANUP_PROJECT_CAP,
} from "./lib/constants";
import { findWorktreeSetupForWorkspace } from "./lib/projectWorktreeSetupsRepo";
import { supportsWorktreeSetup, WORKTREE_SETUP_MIN_CLI_VERSION } from "../../lib/worktrees/cli-version";

/** Read the target under its execution claim. Spec: cli-worktrees.md. */
export const getExecutionWorkspace = query({
  args: {
    threadId: v.id("cliThreads"),
    sessionId: v.id("cliSessions"),
    apiKey: v.optional(v.string()),
  },
  returns: cliExecutionWorkspaceValidator,
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);
    const { thread, profile } = await requireThreadClaimedBySession(ctx, principal, args.threadId, args.sessionId, { started: true });
    return toExecutionWorkspace(thread, profile);
  },
});

/** Persist a verified target with a compare-and-set on its previous path. Spec: cli-worktrees.md. */
export const resolveExecutionWorkspace = mutation({
  args: {
    threadId: v.id("cliThreads"),
    sessionId: v.id("cliSessions"),
    apiKey: v.optional(v.string()),
    expectedPath: v.string(),
    path: v.string(),
    repositoryId: v.string(),
    worktreeId: v.optional(v.string()),
    branch: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);
    const { thread, profile } = await requireThreadClaimedBySession(ctx, principal, args.threadId, args.sessionId, { started: true });
    const workspace = toExecutionWorkspace(thread, profile);
    ensure(workspace.path).eq(args.expectedPath, errors.WORKSPACE_CHANGED);
    const worktree = await ensure(workspace.worktree).notNull(errors.WORKTREE_SPEC_MISSING);
    ensure(worktree.status).eq("created", errors.WORKTREE_SPEC_MISSING);
    const parent = await ensure(
      profile.paths.find((path) => path.id === worktree.parentPathId && isWorktreeParent(profile.paths, path))
    ).notNull(errors.WORKSPACE_PARENT_MISSING);
    if (worktree.repositoryId) {
      ensure(args.repositoryId).eq(worktree.repositoryId, errors.WORKSPACE_REPOSITORY_CHANGED);
    }
    const movedToParent = args.path === parent.path;
    if (!movedToParent) {
      ensure(args.worktreeId).notNull(errors.WORKSPACE_REPOSITORY_CHANGED);
      if (worktree.worktreeId) {
        ensure(args.worktreeId).eq(worktree.worktreeId, errors.WORKSPACE_REPOSITORY_CHANGED);
      }
    }
    const target = movedToParent
      ? { paths: profile.paths, entryId: parent.id }
      : upsertWorktreePathEntry(profile.paths, {
          parentPathId: parent.id,
          path: args.path,
          branch: args.branch ?? worktree.branch,
        });
    await setProfilePathsIfChanged(ctx, profile, target.paths);
    await repointThreadPath(ctx, thread._id, {
      pathId: target.entryId,
      path: args.path,
      worktree: movedToParent
        ? undefined
        : { ...worktree, repositoryId: args.repositoryId, worktreeId: args.worktreeId },
      previousWorkingDirectory: args.path !== workspace.path ? workspace.path : undefined,
      legacyCheckpointsUnsafe: movedToParent,
      executionBranch: args.branch,
    });
    return null;
  },
});

/** Agent-driven move into a worktree, effective from the next run. Spec: cli-worktrees.md#agent-driven-worktree-move. */
export const moveThread = mutation({
  args: {
    threadId: v.id("cliThreads"),
    path: v.string(),
    repositoryId: v.string(),
    worktreeId: v.string(),
    branch: v.string(),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const thread = await ensure(getThreadById(ctx, args.threadId)).notDeleted(errors.THREAD_NOT_FOUND);
    ensure(thread.userId).eq(user._id, errors.NOT_AUTHORIZED);
    ensure(isContainerThread(thread)).isFalse(errors.CLI_ON_CONTAINER);
    await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
    const profile = await ensure(getCliProfileById(ctx, thread.profileId)).notDeleted(errors.PROFILE_NOT_FOUND);

    const workspace = toExecutionWorkspace(thread, profile);
    if (args.path === workspace.path) return null;
    const current = workspace.worktree;
    ensure(current?.status).notEq("pending", errors.MOVE_WORKTREE_PENDING);
    if (current?.repositoryId) {
      ensure(args.repositoryId).eq(current.repositoryId, errors.WORKSPACE_REPOSITORY_CHANGED);
    }
    const parent = await ensure(
      profile.paths.find((path) => path.id === (current?.parentPathId ?? thread.pathId) && path.kind !== "worktree")
    ).notNull(errors.WORKSPACE_PARENT_MISSING);
    ensure(isWorktreeParent(profile.paths, parent)).isTrue(errors.WORKTREE_PARENT_IS_FOLDER);
    const target = upsertWorktreePathEntry(profile.paths, { parentPathId: parent.id, path: args.path, branch: args.branch });
    ensure(target.paths.find((path) => path.id === target.entryId))
      .satisfies((entry) => entry?.kind === "worktree" && entry.parentPathId === parent.id, errors.MOVE_TARGET_NOT_WORKTREE);

    const ranIn = (thread.git?.movedByAgent && thread.git.previousWorkingDirectory) || workspace.path;
    await setProfilePathsIfChanged(ctx, profile, target.paths);
    await repointThreadPath(ctx, thread._id, {
      pathId: target.entryId,
      path: args.path,
      worktree: {
        parentPathId: parent.id,
        parentPath: parent.path,
        parentGitRemoteUrl: parent.gitRemoteUrl,
        repositoryId: args.repositoryId,
        worktreeId: args.worktreeId,
        branch: args.branch,
        status: "created",
      },
      // A run may still be executing in the directory before an earlier pending move.
      previousWorkingDirectory: ranIn === args.path ? null : ranIn,
      movedByAgent: true,
      // Old checkpoints lack the checkout identity; Undo must not apply them here.
      legacyCheckpointsUnsafe: true,
      executionBranch: args.branch,
    });
    return null;
  },
});

/**
 * CLI: sync scanned worktrees into the profile's path entries. Called after
 * registration, after fulfilling a rescan op, and after creating/removing a
 * worktree. The CLI speaks in absolute paths; the server owns entry ids.
 */
export const sync = mutation({
  args: {
    profileId: v.id("cliProfiles"),
    sessionId: v.id("cliSessions"),
    scannedParentPaths: v.array(v.string()),
    worktrees: v.array(
      v.object({
        parentPath: v.string(),
        path: v.string(),
        branch: v.string(),
        lastCommit: v.optional(cliWorktreeLastCommitValidator),
      })
    ),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);

    const session = await requireSessionOwnership(ctx, principal, args.sessionId);
    ensure(session.profileId).eq(args.profileId, errors.SESSION_PROFILE_MISMATCH);

    const profile = await ensure(getCliProfileById(ctx, args.profileId)).notDeleted(errors.PROFILE_NOT_FOUND);
    ensure(profile.userId).eq(user._id, errors.NOT_AUTHORIZED);
    await requireAuthorizedProject(ctx, principal, profile.projectId, ProjectPermission.CLI_THREAD);

    const merged = mergeWorktreeEntries(profile.paths, {
      scannedParentPaths: args.scannedParentPaths,
      worktrees: args.worktrees,
    });
    const changed = await setProfilePathsIfChanged(ctx, profile, merged);
    if (changed && isDesktopProfile(profile)) await failMovedWorktreeOps(ctx, profile._id, merged);

    return null;
  },
});

/**
 * CLI: resolve a thread's pending worktree after creating it on disk.
 * Registers the worktree as a profile path entry (stable by path string) and
 * repoints the thread at it. Idempotent — safe to call again on retry.
 */
export const resolveCreated = mutation({
  args: {
    threadId: v.id("cliThreads"),
    sessionId: v.id("cliSessions"),
    path: v.string(),
    branch: v.string(),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, BRIDGE);

    const thread = await ensure(getThreadById(ctx, args.threadId)).notDeleted(errors.THREAD_NOT_FOUND);
    // The profile may be deleted by now: a reconnect brings it back, with this path.
    const { session, profile } = await requireRunSession(ctx, principal, thread, args.sessionId);
    ensure(thread.profileId).eq(session.profileId, errors.SESSION_PROFILE_MISMATCH);
    ensure(thread.userId).eq(user._id, errors.NOT_AUTHORIZED);
    // Containers have no checkout of their own to repoint (OS-1556). The
    // `worktree` ensure below would throw anyway — but on missing state, not
    // on the invariant, and only for as long as containers keep no `git`.
    ensure(isContainerThread(thread)).isFalse(errors.CLI_ON_CONTAINER);
    // A project run reports its worktree only on its live claim, under its grants (docs/specs/automations.md#run-as-project).
    if (principal.serviceProjectId) {
      await assertThreadClaimedBySession(ctx, thread, args.sessionId);
      await requireProjectRunGrant(ctx, thread, { kind: "run" });
    }

    const worktree = await ensure(thread.git?.worktree).notNull(errors.WORKTREE_SPEC_MISSING);

    // A CLI too old to run the repo's setup script must not report the worktree as ready.
    if (worktree.status === "pending" && !supportsWorktreeSetup(session.appVersion)) {
      const found = await findWorktreeSetupForWorkspace(ctx, thread.projectId, toExecutionWorkspace(thread, profile));
      if (found) throw new ConvexError(errors.worktreeSetupNeedsCliUpdate(found.repoKey, WORKTREE_SETUP_MIN_CLI_VERSION, args.path));
    }

    const { paths, entryId } = upsertWorktreePathEntry(profile.paths, {
      parentPathId: worktree.parentPathId,
      path: args.path,
      branch: args.branch,
    });
    if (paths !== profile.paths) {
      await setProfilePaths(ctx, profile._id, paths);
    }

    // The run has shown cleanup's notice; the changes themselves came back from git on the machine.
    const { restore, ...spec } = worktree;
    if (thread.pathId !== entryId || worktree.status !== "created" || restore) {
      await repointThreadPath(ctx, thread._id, { pathId: entryId, path: args.path, worktree: { ...spec, status: "created" } });
    }

    return null;
  },
});

// ---------------------------------------------------------------------------
// Automatic cleanup (docs/specs/cli-worktrees.md#automatic-cleanup)
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

const cleanupCandidateValidator = v.object({
  pathId: v.string(),
  path: v.string(),
  parentPath: v.string(),
  branch: v.string(),
  threadIds: v.array(v.id("cliThreads")),
  reason: cliWorktreeCleanupReasonValidator,
});

type WorktreeState = {
  entry: CliProfilePathEntry & { branch: string };
  parent: CliProfilePathEntry;
  threads: Doc<"cliThreads">[];
  /** A thread there is claimed or has a queued message. */
  busy: boolean;
  /** The thread worked in last: its spec gives the base and origin choice. */
  spec: CliThreadWorktree | undefined;
  lastActivityAt: number;
  /** Set when every thread there is done: the latest done time. */
  doneAt?: number;
};

/** A worktree with at least one live thread: what cleanup counts and may remove. */
async function readWorktreeState(ctx: MutationCtx, profile: Doc<"cliProfiles">, entry: CliProfilePathEntry): Promise<WorktreeState | null> {
  if (entry.kind !== "worktree" || !entry.branch) return null;
  const parent = profile.paths.find((path) => path.id === entry.parentPathId && isWorktreeParent(profile.paths, path));
  if (!parent) return null;
  const rows = await listThreadsByProfilePath(ctx, profile._id, entry.id, WORKTREE_CLEANUP_MAX_THREADS + 1);
  if (rows.length > WORKTREE_CLEANUP_MAX_THREADS) return null;
  const threads = rows.filter((thread) => !isContainerThread(thread));
  if (threads.length === 0) return null;
  // Another worktree at the same path (made in a shell) keeps the path's ID: these threads never ran in it.
  if (threads.some((thread) => toExecutionWorkspace(thread, profile).worktree?.branch !== entry.branch)) return null;
  const latest = threads.reduce((a, b) => (b.lastActivityAt > a.lastActivityAt ? b : a));
  return {
    entry: { ...entry, branch: entry.branch },
    parent,
    threads,
    busy: threads.some((thread) => thread.claimedBySessionId !== undefined || thread.hasPendingUserMessages),
    spec: toExecutionWorkspace(latest, profile).worktree,
    lastActivityAt: latest.lastActivityAt,
    // An Inline fork is never marked done; it holds the checkout for a while after its last activity.
    doneAt: threads.every((thread) => thread.inlineForkOf !== undefined || isThreadDone(thread)) ? Math.max(...threads.map((thread) => thread.doneAt ?? thread.lastActivityAt)) : undefined,
  };
}

/** The per-worktree rules; cap and disk depend on the others and only need the hour's floor here. */
function localReason(state: WorktreeState, settings: EnvironmentWorktreeCleanup, now: number): "done" | "idle" | undefined {
  if (state.doneAt !== undefined && now - state.doneAt >= WORKTREE_CLEANUP_DONE_DELAY_MS) return "done";
  if (now - state.lastActivityAt >= settings.idleDays * DAY_MS) return "idle";
  return undefined;
}

async function requireCleanupProfile(ctx: MutationCtx, sessionId: Id<"cliSessions">, apiKey: string | undefined) {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey, BRIDGE);
  const session = await requireSessionOwnership(ctx, principal, sessionId);
  const profile = await ensure(getCliProfileById(ctx, session.profileId)).notDeleted(errors.PROFILE_NOT_FOUND);
  ensure(profile.userId).eq(user._id, errors.NOT_AUTHORIZED);
  await requireAuthorizedProject(ctx, principal, profile.projectId, ProjectPermission.CLI_THREAD);
  const environment = profile.environmentId ? await getEnvironmentById(ctx, profile.environmentId) : null;
  const settings = environment && !environment.isDeleted ? toWorktreeCleanup(environment) : null;
  return { profile, environment: settings?.enabled ? environment : null, settings };
}

/**
 * This profile's part of the project's excess over the cap. Every profile counts by its worktree entries, and the
 * shares come from one largest-remainder split in `_id` order, so every worker computes the same ones and they add
 * up to the excess. ponytail: shell-made worktrees count; exact counts would read every member's threads.
 */
async function capShare(ctx: MutationCtx, profile: Doc<"cliProfiles">, environmentId: Id<"environments">): Promise<number> {
  const counts = (await listActiveProfilesByEnvironment(ctx, environmentId))
    .filter((other) => other.projectId === profile.projectId)
    .map((other) => ({ id: other._id, count: other.paths.filter((entry) => entry.kind === "worktree").length }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const total = counts.reduce((sum, row) => sum + row.count, 0);
  const excess = total - WORKTREE_CLEANUP_PROJECT_CAP;
  if (excess <= 0) return 0;
  const shares = counts.map((row) => ({ ...row, share: Math.floor((excess * row.count) / total), rest: ((excess * row.count) % total) / total }));
  let left = excess - shares.reduce((sum, row) => sum + row.share, 0);
  for (const row of [...shares].sort((a, b) => b.rest - a.rest)) {
    if (left <= 0) break;
    row.share += 1;
    left -= 1;
  }
  return shares.find((row) => row.id === profile._id)?.share ?? 0;
}

/** Worktree entries one plan reads: a backlog is read in turns, an hour each. */
const PLAN_MAX_WORKTREES = 100;

/**
 * CLI: this profile's worktrees to remove now, rules in order: done a day, idle past the setting, its share of the
 * project's excess over the cap, then (disk under 15% free) the rest, oldest first. A mutation: queries can't read the clock.
 */
export const planCleanup = mutation({
  args: {
    sessionId: v.id("cliSessions"),
    freePercent: v.number(),
    apiKey: v.optional(v.string()),
  },
  returns: v.object({ enabled: v.boolean(), worktrees: v.array(cleanupCandidateValidator) }),
  handler: async (ctx, args) => {
    const { profile, environment, settings } = await requireCleanupProfile(ctx, args.sessionId, args.apiKey);
    if (!environment || !settings) {
      if (profile.oversizedWorktrees) await setOversizedWorktrees(ctx, profile._id, []);
      return { enabled: false, worktrees: [] };
    }

    const now = Date.now();
    const entries = profile.paths.filter((entry) => entry.kind === "worktree");
    // ponytail: a fixed window that moves each hour; a profile with thousands of worktrees takes many hours to cover.
    const start = entries.length > PLAN_MAX_WORKTREES ? (Math.floor(now / (60 * 60 * 1000)) * PLAN_MAX_WORKTREES) % entries.length : 0;
    const window = [...entries.slice(start), ...entries.slice(0, start)].slice(0, PLAN_MAX_WORKTREES);
    const states = (await Promise.all(window.map((entry) => readWorktreeState(ctx, profile, entry)))).filter((state) => state !== null);
    const free = states.filter((state) => !state.busy);
    // One too large to save stays every sweep; it is tried again, so it stays flagged, but takes no cap slot.
    const oversized = new Set((profile.oversizedWorktrees ?? []).map((worktree) => worktree.path));
    const picked = new Map<string, { state: WorktreeState; reason: CliWorktreeCleanupReason }>();
    for (const state of free) {
      const reason = localReason(state, settings, now);
      if (reason) picked.set(state.entry.id, { state, reason });
    }
    const unused = free.filter((state) => !picked.has(state.entry.id) && now - state.lastActivityAt >= WORKTREE_CLEANUP_MIN_IDLE_MS)
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt);

    let share = (await capShare(ctx, profile, environment._id))
      - [...picked.values()].filter(({ state }) => !oversized.has(state.entry.path)).length;
    for (const state of unused) {
      if (share <= 0) break;
      picked.set(state.entry.id, { state, reason: "cap" });
      if (!oversized.has(state.entry.path)) share -= 1;
    }

    // Disk pressure: the CLI removes these in order until free space is back over 25%.
    const disk = args.freePercent < WORKTREE_CLEANUP_DISK_FREE_PERCENT ? unused.filter((state) => !picked.has(state.entry.id)) : [];
    return {
      enabled: true,
      worktrees: [...picked.values(), ...disk.map((state) => ({ state, reason: "disk" as const }))].map(({ state, reason }) => ({
        pathId: state.entry.id,
        path: state.entry.path,
        parentPath: state.parent.path,
        branch: state.entry.branch,
        threadIds: state.threads.map((thread) => thread._id),
        reason,
      })),
    };
  },
});

/**
 * CLI, after saving the changes and before deleting the worktree: points its threads back at the parent with a pending
 * spec that recreates it, and drops the path entry so no new thread picks the folder. False when cleanup is off, a run
 * started, or the worktree no longer meets a rule.
 */
export const removeForCleanup = mutation({
  args: {
    sessionId: v.id("cliSessions"),
    pathId: v.string(),
    reason: cliWorktreeCleanupReasonValidator,
    apiKey: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { profile, settings, environment } = await requireCleanupProfile(ctx, args.sessionId, args.apiKey);
    if (!environment || !settings) return false;
    const entry = profile.paths.find((path) => path.id === args.pathId);
    const state = entry ? await readWorktreeState(ctx, profile, entry) : null;
    if (!entry || !state || state.busy || (await isPathInUse(ctx, profile, entry, "path"))) return false;
    // A lane of the same branch being set up from the parent may be reusing this folder (resolution repoints it later).
    const setting = await listThreadsClaimedBySession(ctx, args.sessionId);
    if (setting.some((thread) => !thread.isDeleted && thread.git?.worktree?.status === "pending"
      && thread.git.worktree.branch === state.entry.branch && thread.git.worktree.parentPathId === state.parent.id)) return false;
    // The plan is minutes old by now: a rule must still hold, and the notice names the one that does.
    const now = Date.now();
    const local = localReason(state, settings, now);
    const reason: CliWorktreeCleanupReason | undefined = args.reason === "done" || args.reason === "idle"
      ? local
      : now - state.lastActivityAt < WORKTREE_CLEANUP_MIN_IDLE_MS ? undefined
      : args.reason === "cap" ? ((await capShare(ctx, profile, environment._id)) > 0 ? "cap" : undefined)
      : "disk";
    if (!reason) return false;

    const restore = { reason, ...(reason === "idle" ? { idleDays: settings.idleDays } : {}), removedAt: now };
    for (const thread of state.threads) {
      await repointThreadPath(ctx, thread._id, {
        pathId: state.parent.id,
        path: state.parent.path,
        worktree: {
          parentPathId: state.parent.id,
          parentPath: state.parent.path,
          parentGitRemoteUrl: state.parent.gitRemoteUrl,
          repositoryId: state.spec?.repositoryId,
          branch: state.entry.branch,
          baseRef: state.spec?.baseRef,
          startFromOrigin: state.spec?.startFromOrigin,
          status: "pending",
          restore,
        },
      });
    }
    // The CLI's scan after removal agrees; if the folder stays, the scan lists it again.
    await setProfilePaths(ctx, profile._id, profile.paths.filter((path) => path.id !== entry.id));
    return true;
  },
});

/** CLI: worktrees cleanup left because their changes are over the cap; admins see the count and size. */
export const reportOversizedWorktrees = mutation({
  args: {
    sessionId: v.id("cliSessions"),
    // The worktrees this sweep measured; flags on the others stay.
    checked: v.array(v.string()),
    worktrees: v.array(oversizedWorktreeValidator),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { profile } = await requireCleanupProfile(ctx, args.sessionId, args.apiKey);
    const known = new Set(profile.paths.filter((entry) => entry.kind === "worktree").map((entry) => entry.path));
    const checked = new Set(args.checked);
    const worktrees = [...(profile.oversizedWorktrees ?? []).filter((worktree) => !checked.has(worktree.path)), ...args.worktrees]
      .filter((worktree) => known.has(worktree.path));
    if (JSON.stringify(worktrees) !== JSON.stringify(profile.oversizedWorktrees ?? [])) await setOversizedWorktrees(ctx, profile._id, worktrees);
    return null;
  },
});
