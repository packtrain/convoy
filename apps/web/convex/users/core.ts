import { internalMutation, mutation, query, type QueryCtx, type MutationCtx } from "../_generated/server";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { UserIdentity } from "convex/server";
import { v, type Infer } from "convex/values";
import { ConvexError } from "convex/values";
import {
  getAuthenticatedUser,
  getOptionalAuthenticatedUser,
  isConvexAuthDeployment,
  isConvexAuthIdentity,
  isEmailVerificationOff,
  resolveIdentityUser,
} from "../lib/access/auth";
import { normalizeEmail } from "../lib/shared/strings";
import { authMethodValidator, emailPasswordMethodValidator } from "./lib/validators";
import { OrgRole, ProjectRole } from "../../lib/authz/roles";
import { OrgPermission, ProjectPermission } from "../../lib/authz/permissions";
import { authorizeProjectAccess, hasOrgPermission } from "../lib/access/permissions";
import { getOrganizationById, getOrganizationBySlug, insertOrganization } from "../organizations/lib/organizationsRepo";
import {
  insertMembership as insertOrgMembership,
  listMembershipsForUser as listOrgMembershipsForUser,
} from "../organizations/lib/membersRepo";
import { insertProject, initializeProjectLists } from "../projects/lib/projectsRepo";
import { insertMembership as insertProjectMembership } from "../projects/lib/membersRepo";
import { createInboxList } from "../tasks/lib/taskListsRepo";
import {
  getUserById,
  CLAIMING_DEMO_USER_TOKEN_IDENTIFIER,
  getUserByTokenIdentifier,
  insertUser,
  listUsersByEmail,
  setUserSetupProjectId,
  setUserSetupThreadId,
  updateUserProfile,
  upsertUserFromIdentity,
} from "./lib/usersRepo";
import { errors, notAuthenticatedError } from "./errors";
import { findValidAgentKey } from "../cli/lib/permissions";
import { findEnvironmentByApiKeyId } from "../cli/lib/environmentsRepo";
import { getThreadById } from "../cli/threads/lib/cliThreadsRepo";

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

function generateRandomSuffix(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let result = "";
  for (let i = 0; i < 8; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * The caller's user row. Clerk identities are upserted from their claims; a Convex
 * Auth user already exists, created by `createAuthUser` at sign-up.
 */
async function ensureIdentityUser(
  ctx: MutationCtx,
  identity: UserIdentity
): Promise<{ user: Doc<"users">; isNewUser: boolean }> {
  if (!isConvexAuthIdentity(identity)) {
    return upsertUserFromIdentity(ctx, identity);
  }
  const user = await resolveIdentityUser(ctx, identity);
  if (!user) {
    throw notAuthenticatedError();
  }
  return { user, isNewUser: false };
}

export const store = mutation({
  args: {},
  returns: v.id("users"),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw notAuthenticatedError();
    }

    const { user } = await ensureIdentityUser(ctx, identity);
    return user._id;
  },
});

const onboardResultValidator = v.object({
  organizationId: v.id("organizations"),
  organizationSlug: v.string(),
  isNewUser: v.boolean(),
  // First-run setup is still open (docs/specs/onboarding.md).
  setupPending: v.boolean(),
});

/**
 * Land the user in their first organization, creating a default workspace
 * with a starter project on first onboarding.
 */
async function onboardUser(
  ctx: MutationCtx,
  user: Doc<"users">,
  isNewUser: boolean,
  desktop?: { organization: string; name: string; alias: string }
): Promise<Infer<typeof onboardResultValidator> & { projectId?: Id<"projects"> }> {
  const userId = user._id;
  const userName = user.name || "User";
  // Returning users land in their first organization
  const memberships = await listOrgMembershipsForUser(ctx, userId);
  if (memberships.length > 0) {
    const firstOrg = await getOrganizationById(ctx, memberships[0].organizationId);
    if (!firstOrg) {
      throw new Error("Organization not found for existing membership");
    }
    return { organizationId: firstOrg._id, organizationSlug: firstOrg.slug, isNewUser, setupPending: user.setupProjectId !== undefined };
  }

  const baseSlug = desktop ? generateSlug(desktop.organization) || "workspace" : generateSlug(userName);

  let orgSlug: string;
  let attempts = 0;
  const maxAttempts = 10;

  do {
    orgSlug = `${baseSlug}-${generateRandomSuffix()}`;
    const existingOrg = await getOrganizationBySlug(ctx, orgSlug);
    if (!existingOrg) break;
    attempts++;
  } while (attempts < maxAttempts);

  if (attempts >= maxAttempts) {
    throw new Error("Failed to generate unique organization slug");
  }

  const orgId = await insertOrganization(ctx, { name: desktop?.organization ?? `${userName}'s Organization`, slug: orgSlug }, userId);
  await insertOrgMembership(ctx, orgId, userId, OrgRole.OWNER);

  const projectId = await insertProject(ctx, { organizationId: orgId, name: desktop?.name ?? "My First Workspace", alias: desktop?.alias ?? "MFW" }, userId);

  // Every project owns a persisted default "Inbox" List (OS-842).
  const inboxListId = await createInboxList(ctx, { projectId, userId });
  await initializeProjectLists(ctx, projectId, inboxListId, userId);

  await insertProjectMembership(ctx, projectId, userId, ProjectRole.PROJECT_ADMIN);
  if (!desktop) await setUserSetupProjectId(ctx, userId, projectId);

  return { organizationId: orgId, organizationSlug: orgSlug, isNewUser: true, setupPending: !desktop, ...(desktop && { projectId }) };
}

async function desktopOwner(ctx: QueryCtx, apiKey: string) {
  const key = await findValidAgentKey(ctx, apiKey);
  const environment = key && await findEnvironmentByApiKeyId(ctx, key._id);
  if (!key?.userId || environment?.scope !== "user" || environment.userId !== key.userId || environment.isDeleted) {
    throw notAuthenticatedError();
  }
  const user = await getUserById(ctx, key.userId);
  if (!user) throw notAuthenticatedError();
  return user;
}

export const desktopAccount = query({
  args: { apiKey: v.string() },
  returns: v.object({ needsProject: v.boolean() }),
  handler: async (ctx, { apiKey }) => {
    const user = await desktopOwner(ctx, apiKey);
    return { needsProject: (await listOrgMembershipsForUser(ctx, user._id)).length === 0 };
  },
});

export const createDesktopProject = mutation({
  args: { apiKey: v.string(), organization: v.string(), name: v.string(), alias: v.string() },
  returns: v.id("projects"),
  handler: async (ctx, args) => {
    const user = await desktopOwner(ctx, args.apiKey);
    const organization = args.organization.trim();
    const name = args.name.trim();
    if (![organization, name].every(value => value.length <= 60 && /\S.*\S/.test(value)) || !/^[A-Z][A-Z0-9]{1,4}$/.test(args.alias)) {
      throw new ConvexError("Enter an organization, workspace and valid workspace key.");
    }
    const result = await onboardUser(ctx, user, true, { organization, name, alias: args.alias });
    if (!result.projectId) throw new ConvexError("Your memberships changed. Reload workspaces.");
    return result.projectId;
  },
});

export const finishDesktopSetup = mutation({
  args: { apiKey: v.string() },
  returns: v.null(),
  handler: async (ctx, { apiKey }) => {
    const user = await desktopOwner(ctx, apiKey);
    if (user.setupProjectId) await setUserSetupProjectId(ctx, user._id, undefined);
    return null;
  },
});

export const onboard = mutation({
  args: {},
  returns: onboardResultValidator,
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw notAuthenticatedError();
    }

    const { user, isNewUser } = await ensureIdentityUser(ctx, identity);
    return onboardUser(ctx, user, isNewUser);
  },
});

const setupValidator = v.object({
  organization: v.object({ _id: v.id("organizations"), name: v.string(), slug: v.string() }),
  project: v.object({ _id: v.id("projects"), name: v.string(), alias: v.string() }),
  threadId: v.optional(v.id("cliThreads")),
});

/** The caller's open first-run setup, or null once it ended or its records are out of reach (docs/specs/onboarding.md). */
export const getSetup = query({
  args: {},
  returns: v.union(setupValidator, v.null()),
  handler: async (ctx) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    if (!user?.setupProjectId) return null;
    const access = await authorizeProjectAccess(ctx, user._id, user.setupProjectId, ProjectPermission.PROJECT_UPDATE);
    if (!access) return null;
    const { project } = access;
    const organization = await getOrganizationById(ctx, project.organizationId);
    if (!organization || organization.isDeleted || !(await hasOrgPermission(ctx, user._id, organization._id, OrgPermission.ORG_UPDATE))) {
      return null;
    }
    return {
      organization: { _id: organization._id, name: organization.name, slug: organization.slug },
      project: { _id: project._id, name: project.name, alias: project.alias },
      ...(user.setupThreadId && { threadId: user.setupThreadId }),
    };
  },
});

/** Record the thread setup waits on; the first link wins (docs/specs/onboarding.md#first-thread). */
export const linkSetupThread = mutation({
  args: { threadId: v.id("cliThreads") },
  returns: v.null(),
  handler: async (ctx, { threadId }) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user.setupProjectId) throw new ConvexError(errors.SETUP_NOT_OPEN);
    if (user.setupThreadId) throw new ConvexError(errors.SETUP_THREAD_ALREADY_LINKED);
    const thread = await getThreadById(ctx, threadId);
    if (thread?.userId !== user._id || thread.projectId !== user.setupProjectId) throw new ConvexError(errors.SETUP_THREAD_NOT_IN_SETUP);
    await setUserSetupThreadId(ctx, user._id, threadId);
    return null;
  },
});

/** Skip or finish first-run setup; a no-op once it has ended. */
export const finishSetup = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    if (user.setupProjectId) await setUserSetupProjectId(ctx, user._id, undefined);
    return null;
  },
});

/**
 * Convex Auth `createUser`. Email sign-up runs before the address is known, so `onAuthSignIn`
 * fills it in. Google reuses a user by verified address (docs/specs/auth-adapters.md#google).
 */
export const createAuthUser = internalMutation({
  args: { method: authMethodValidator },
  returns: v.id("users"),
  handler: async (ctx, { method }) => {
    if (!isConvexAuthDeployment()) {
      throw new ConvexError("Convex Auth sign-up is not enabled on this deployment");
    }
    if (method.name === "emailPassword") {
      // Only inside `auth.claimDemoUser`, which marks the demo row and signs up in one transaction.
      const claiming = await getUserByTokenIdentifier(ctx, CLAIMING_DEMO_USER_TOKEN_IDENTIFIER);
      if (claiming) return claiming._id;
      return (await insertUser(ctx, { email: "", name: "" }))._id;
    }
    const { profile } = method;
    const email = profile.emailVerified && profile.email ? normalizeEmail(profile.email) : "";
    if (email) {
      // Only a proven address: one registered with verification off may belong to someone else.
      const users = await listUsersByEmail(ctx, email);
      const existing = users.find((user) => user.tokenIdentifier === undefined && user.emailVerifiedAt !== undefined);
      if (existing) return existing._id;
    }
    const name = profile.name || email.split("@")[0] || "User";
    const emailVerifiedAt = email ? Date.now() : undefined;
    return (await insertUser(ctx, { email, name, avatarUrl: profile.picture, emailVerifiedAt }))._id;
  },
});

/**
 * Convex Auth `onSignIn`: copies the verified address into `users.email`, which member
 * lists and `by_email` read. The name defaults to the address's local part.
 */
export const onAuthSignIn = internalMutation({
  args: { method: emailPasswordMethodValidator, userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const user = await getUserById(ctx, userId);
    const verified = await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId });
    const email = verified === null ? null : normalizeEmail(verified);
    if (!user || email === null || (email === user.email && user.name)) {
      return null;
    }
    const name = user.name || email.split("@")[0];
    if (email === user.email) {
      await updateUserProfile(ctx, userId, { name });
      return null;
    }
    // Proven only when written with verification on; turning it on later doesn't vouch for an older address.
    const emailVerifiedAt = isEmailVerificationOff() ? undefined : Date.now();
    await updateUserProfile(ctx, userId, { email, name, emailVerifiedAt });
    return null;
  },
});

export const current = query({
  args: {},
  returns: v.union(
    v.object({
      _id: v.id("users"),
      _creationTime: v.number(),
      tokenIdentifier: v.optional(v.string()),
      email: v.string(),
      name: v.string(),
      avatarUrl: v.optional(v.string()),
      emailVerifiedAt: v.optional(v.number()),
      setupProjectId: v.optional(v.id("projects")),
      setupThreadId: v.optional(v.id("cliThreads")),
      createdAt: v.number(),
      updatedAt: v.number(),
    }),
    v.null()
  ),
  handler: async (ctx) => {
    return await getOptionalAuthenticatedUser(ctx);
  },
});

/**
 * Sync user profile from Clerk identity to Convex.
 * Call this after updating user profile in Clerk to ensure Convex stays in sync.
 * Identity-owned fields (email/avatarUrl) are always sourced from Clerk identity.
 */
export const syncProfile = mutation({
  args: {
    name: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const identity = await ctx.auth.getUserIdentity();

    await updateUserProfile(ctx, user._id, {
      // Name may come from explicit input, but identity-owned fields never do.
      name: args.name ?? identity?.name ?? user.name,
      email: identity?.email ?? user.email,
      avatarUrl: identity?.pictureUrl ?? user.avatarUrl,
    });

    return null;
  },
});
