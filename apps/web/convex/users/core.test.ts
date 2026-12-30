/// <reference types="vite/client" />
import { expect, test, describe } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext, gen } from "../../convex-testing";
import { errors } from "./errors";

describe("users", () => {
  describe("store", () => {
    test("should create new user from auth identity", async () => {
      const ctx = createTestContext();

      const tokenIdentifier = gen.tokenIdentifier();
      const email = gen.email();
      const name = "Test User";

      const asUser = ctx.t.withIdentity({
        tokenIdentifier,
        email,
        name,
        pictureUrl: "https://example.com/avatar.png",
      });

      const userId = await asUser.mutation(api.users.core.store, {});

      // Verify user was created
      expect(userId).toBeDefined();

      // Check user data in DB
      await ctx.t.run(async (runCtx) => {
        const user = await runCtx.db.get("users", userId);
        expect(user).toBeDefined();
        expect(user?.tokenIdentifier).toBe(tokenIdentifier);
        expect(user?.email).toBe(email);
        expect(user?.name).toBe(name);
        expect(user?.avatarUrl).toBe("https://example.com/avatar.png");
      });
    });

    test("should return existing user ID if unchanged", async () => {
      const ctx = createTestContext();
      const { user, asUser } = await ctx.setupUser();

      // Call store again with same identity
      const userId = await asUser.mutation(api.users.core.store, {});

      expect(userId).toBe(user._id);
    });

    test("should update existing user on changed info", async () => {
      const ctx = createTestContext();
      const { user, t } = await ctx.setupUser();

      // Create identity with updated info
      const updatedName = "Updated Name";
      const updatedEmail = "updated@test.com";

      const asUpdatedUser = t.withIdentity({
        tokenIdentifier: user.tokenIdentifier,
        email: updatedEmail,
        name: updatedName,
        pictureUrl: "https://example.com/new-avatar.png",
      });

      const userId = await asUpdatedUser.mutation(api.users.core.store, {});

      expect(userId).toBe(user._id);

      // Verify user data was updated
      await t.run(async (runCtx) => {
        const updatedUser = await runCtx.db.get("users", userId);
        expect(updatedUser?.name).toBe(updatedName);
        expect(updatedUser?.email).toBe(updatedEmail);
        expect(updatedUser?.avatarUrl).toBe("https://example.com/new-avatar.png");
      });
    });

    test("should throw when not authenticated", async () => {
      const ctx = createTestContext();

      await expect(ctx.t.mutation(api.users.core.store, {})).rejects.toMatchObject({
        data: {
          code: "AUTH_NOT_AUTHENTICATED",
          message: "Not authenticated",
        },
      });
    });
  });

  describe("onboard", () => {
    test("should create new user + default org + first project", async () => {
      const ctx = createTestContext();

      const tokenIdentifier = gen.tokenIdentifier();
      const email = gen.email();
      const name = "New User";

      const asUser = ctx.t.withIdentity({
        tokenIdentifier,
        email,
        name,
      });

      const result = await asUser.mutation(api.users.core.onboard, {});

      expect(result.isNewUser).toBe(true);
      expect(result.organizationId).toBeDefined();
      expect(result.organizationSlug).toBeDefined();
      expect(result.setupPending).toBe(true);

      // Verify user, org, and project were created
      await ctx.t.run(async (runCtx) => {
        // Check user
        const user = await runCtx.db
          .query("users")
          .withIndex("by_token", (q) => q.eq("tokenIdentifier", tokenIdentifier))
          .unique();
        expect(user).toBeDefined();

        // Check org
        const org = await runCtx.db.get("organizations", result.organizationId);
        expect(org).toBeDefined();
        expect(org?.name).toBe(`${name}'s Organization`);

        // Check membership
        const membership = await runCtx.db
          .query("organizationMembers")
          .withIndex("by_organization_and_user", (q) => q.eq("organizationId", result.organizationId).eq("userId", user!._id))
          .unique();
        expect(membership).toBeDefined();
        expect(membership?.role).toBe("owner");

        // Check project was created
        const projects = await runCtx.db
          .query("projects")
          .withIndex("by_organization_and_isDeleted_and_isArchived", (q) => q.eq("organizationId", result.organizationId).eq("isDeleted", false))
          .collect();
        expect(projects).toHaveLength(1);
        expect(projects[0].name).toBe("My First Workspace");
        expect(projects[0].alias).toBe("MFW");
        // Spec (onboarding.md): the starter project's setup opens with it.
        expect(user?.setupProjectId).toBe(projects[0]._id);
      });
    });

    test("creates the Inbox List as the starter project's default List", async () => {
      const ctx = createTestContext();

      const asUser = ctx.t.withIdentity({
        tokenIdentifier: gen.tokenIdentifier(),
        email: gen.email(),
        name: "New User",
      });

      const result = await asUser.mutation(api.users.core.onboard, {});

      await ctx.t.run(async (runCtx) => {
        const projects = await runCtx.db
          .query("projects")
          .withIndex("by_organization_and_isDeleted_and_isArchived", (q) => q.eq("organizationId", result.organizationId).eq("isDeleted", false))
          .collect();
        expect(projects).toHaveLength(1);

        // Spec (task-lists.md): new projects create an Inbox List and set it
        // as projects.defaultListId.
        const project = projects[0];
        expect(project.defaultListId).toBeDefined();

        const inboxList = await runCtx.db.get("taskLists", project.defaultListId as Id<"taskLists">);
        expect(inboxList?.name).toBe("Inbox");
        expect(inboxList?.projectId).toBe(project._id);
        // Spec (project-sidebar-pinned-lists.md): Inbox and Backlog start pinned.
        expect(inboxList?.isPinned).toBe(true);
        expect(project.pinnedSystemLists?.map((pin) => pin.key)).toEqual(["backlog"]);
      });
    });

    test("should return existing org for existing user", async () => {
      const ctx = createTestContext();
      const { user, org, asUser } = await ctx.setupOrg();

      const result = await asUser.mutation(api.users.core.onboard, {});

      expect(result.isNewUser).toBe(false);
      expect(result.organizationId).toBe(org._id);
      expect(result.organizationSlug).toBe(org.slug);
      expect(result.setupPending).toBe(false);
    });

    test("should update user info on re-onboard", async () => {
      const ctx = createTestContext();
      const { user, t } = await ctx.setupOrg();

      const updatedName = "Re-onboarded User";

      const asUpdatedUser = t.withIdentity({
        tokenIdentifier: user.tokenIdentifier,
        email: "updated@test.com",
        name: updatedName,
      });

      await asUpdatedUser.mutation(api.users.core.onboard, {});

      // Verify user data was updated
      await t.run(async (runCtx) => {
        const updatedUser = await runCtx.db.get("users", user._id);
        expect(updatedUser?.name).toBe(updatedName);
        expect(updatedUser?.email).toBe("updated@test.com");
      });
    });

    test("should throw when not authenticated", async () => {
      const ctx = createTestContext();

      await expect(ctx.t.mutation(api.users.core.onboard, {})).rejects.toMatchObject({
        data: {
          code: "AUTH_NOT_AUTHENTICATED",
          message: "Not authenticated",
        },
      });
    });
  });

  // Spec: docs/specs/onboarding.md
  describe("setup", () => {
    async function onboardNewUser() {
      const ctx = createTestContext();
      const asUser = ctx.t.withIdentity({ tokenIdentifier: gen.tokenIdentifier(), email: gen.email(), name: "Ada" });
      const result = await asUser.mutation(api.users.core.onboard, {});
      return { ctx, asUser, result };
    }

    test("shows the starter organization and project until setup is finished, once", async () => {
      const { ctx, asUser, result } = await onboardNewUser();

      const setup = await asUser.query(api.users.core.getSetup, {});
      expect(setup).toMatchObject({
        organization: { _id: result.organizationId, name: "Ada's Organization", slug: result.organizationSlug },
        project: { name: "My First Workspace", alias: "MFW" },
      });

      // A refresh re-runs onboarding: still the one workspace, setup still open.
      const again = await asUser.mutation(api.users.core.onboard, {});
      expect(again).toMatchObject({ organizationId: result.organizationId, isNewUser: false, setupPending: true });

      await asUser.mutation(api.users.core.finishSetup, {});
      await asUser.mutation(api.users.core.finishSetup, {});
      expect(await asUser.query(api.users.core.getSetup, {})).toBeNull();
      expect((await asUser.mutation(api.users.core.onboard, {})).setupPending).toBe(false);

      await ctx.t.run(async (runCtx) => {
        const organizations = await runCtx.db.query("organizations").collect();
        const projects = await runCtx.db.query("projects").collect();
        const lists = await runCtx.db.query("taskLists").collect();
        expect(organizations).toHaveLength(1);
        expect(projects).toHaveLength(1);
        expect(lists.filter((list) => list.name === "Inbox")).toHaveLength(1);
        expect(await runCtx.db.query("tasks").collect()).toHaveLength(0);
      });
    });

    test("links the first thread the user starts in the setup project until setup is finished", async () => {
      const { ctx, asUser } = await onboardNewUser();
      const setup = (await asUser.query(api.users.core.getSetup, {}))!;
      const user = (await asUser.query(api.users.core.current, {}))!;
      const profile = await ctx.cliProfile(user._id, setup.project._id);
      const thread = await ctx.cliThread(user._id, setup.project._id, profile._id);
      const other = await ctx.setupProject();
      const elsewhere = await ctx.cliThread(user._id, other.project._id, (await ctx.cliProfile(user._id, other.project._id))._id);
      const theirs = await ctx.cliThread(other.user._id, setup.project._id, (await ctx.cliProfile(other.user._id, setup.project._id))._id);

      await expect(asUser.mutation(api.users.core.linkSetupThread, { threadId: elsewhere._id })).rejects.toThrow(errors.SETUP_THREAD_NOT_IN_SETUP);
      await expect(asUser.mutation(api.users.core.linkSetupThread, { threadId: theirs._id })).rejects.toThrow(errors.SETUP_THREAD_NOT_IN_SETUP);
      await asUser.mutation(api.users.core.linkSetupThread, { threadId: thread._id });
      expect(await asUser.query(api.users.core.getSetup, {})).toMatchObject({ threadId: thread._id });
      expect((await asUser.query(api.users.core.current, {}))?.setupThreadId).toBe(thread._id);
      await expect(asUser.mutation(api.users.core.linkSetupThread, { threadId: thread._id })).rejects.toThrow(
        errors.SETUP_THREAD_ALREADY_LINKED
      );

      await asUser.mutation(api.users.core.finishSetup, {});
      expect((await asUser.query(api.users.core.current, {}))?.setupThreadId).toBeUndefined();
      await expect(asUser.mutation(api.users.core.linkSetupThread, { threadId: thread._id })).rejects.toThrow(errors.SETUP_NOT_OPEN);
    });

    test("is null for a user who never had a starter workspace or no longer administers it", async () => {
      const ctx = createTestContext();
      const { asUser } = await ctx.setupOrg();
      expect(await asUser.query(api.users.core.getSetup, {})).toBeNull();

      const fresh = await onboardNewUser();
      const setup = await fresh.asUser.query(api.users.core.getSetup, {});
      await fresh.ctx.t.run(async (runCtx) => {
        await runCtx.db.patch("projects", setup!.project._id, { isDeleted: true });
      });
      expect(await fresh.asUser.query(api.users.core.getSetup, {})).toBeNull();
    });

    test("is null when signed out", async () => {
      const ctx = createTestContext();
      expect(await ctx.t.query(api.users.core.getSetup, {})).toBeNull();
    });
  });

  describe("current", () => {
    test("should return current user", async () => {
      const ctx = createTestContext();
      const { user, asUser } = await ctx.setupUser();

      const currentUser = await asUser.query(api.users.core.current, {});

      expect(currentUser).toBeDefined();
      expect(currentUser?._id).toBe(user._id);
      expect(currentUser?.email).toBe(user.email);
      expect(currentUser?.name).toBe(user.name);
    });

    test("should return null if unauthenticated", async () => {
      const ctx = createTestContext();

      const currentUser = await ctx.t.query(api.users.core.current, {});

      expect(currentUser).toBeNull();
    });

    test("should return null if user not in DB", async () => {
      const ctx = createTestContext();

      // Create identity without corresponding DB user
      const asUser = ctx.t.withIdentity({
        tokenIdentifier: gen.tokenIdentifier(),
        email: gen.email(),
      });

      const currentUser = await asUser.query(api.users.core.current, {});

      expect(currentUser).toBeNull();
    });
  });

  describe("syncProfile", () => {
    test("should update user with explicit name argument", async () => {
      const ctx = createTestContext();
      const { user, asUser, t } = await ctx.setupUser();

      const newName = "Updated Full Name";

      await asUser.mutation(api.users.core.syncProfile, { name: newName });

      // Verify name was updated in DB
      await t.run(async (runCtx) => {
        const updatedUser = await runCtx.db.get("users", user._id);
        expect(updatedUser?.name).toBe(newName);
      });
    });

    test("should use identity for email and avatar even when name is passed", async () => {
      const ctx = createTestContext();
      const { user, t } = await ctx.setupUser();

      const identityEmail = "identity-email@example.com";
      const identityAvatar = "https://example.com/identity-avatar.png";

      const asUserWithDifferentIdentity = t.withIdentity({
        tokenIdentifier: user.tokenIdentifier,
        email: identityEmail,
        name: "Identity Name",
        pictureUrl: identityAvatar,
      });

      const explicitName = "Explicit Name";

      await asUserWithDifferentIdentity.mutation(api.users.core.syncProfile, {
        name: explicitName,
      });

      await t.run(async (runCtx) => {
        const updatedUser = await runCtx.db.get("users", user._id);
        expect(updatedUser?.name).toBe(explicitName);
        expect(updatedUser?.email).toBe(identityEmail);
        expect(updatedUser?.avatarUrl).toBe(identityAvatar);
      });
    });

    test("should fall back to identity when no args provided", async () => {
      const ctx = createTestContext();
      const { user, t } = await ctx.setupUser();

      const identityName = "Identity Fallback Name";
      const identityEmail = "identity-fallback@example.com";
      const identityAvatar = "https://example.com/identity-fallback.png";

      const asUserWithIdentity = t.withIdentity({
        tokenIdentifier: user.tokenIdentifier,
        email: identityEmail,
        name: identityName,
        pictureUrl: identityAvatar,
      });

      // Call without explicit args - should use identity data
      await asUserWithIdentity.mutation(api.users.core.syncProfile, {});

      await t.run(async (runCtx) => {
        const updatedUser = await runCtx.db.get("users", user._id);
        expect(updatedUser?.name).toBe(identityName);
        expect(updatedUser?.email).toBe(identityEmail);
        expect(updatedUser?.avatarUrl).toBe(identityAvatar);
      });
    });

    test("should reject spoofed email/avatar fields in args", async () => {
      const ctx = createTestContext();
      const { user, t } = await ctx.setupUser();

      const asUser = t.withIdentity({
        tokenIdentifier: user.tokenIdentifier,
        email: "identity-only@example.com",
        name: "Identity Name",
        pictureUrl: "https://example.com/identity-only.png",
      });

      const spoofedArgs = {
        name: "New Name",
        email: "spoofed@example.com",
        avatarUrl: "https://example.com/spoofed.png",
      } as unknown as { name?: string };

      await expect(asUser.mutation(api.users.core.syncProfile, spoofedArgs)).rejects.toThrow();

      await t.run(async (runCtx) => {
        const unchangedUser = await runCtx.db.get("users", user._id);
        expect(unchangedUser?.email).toBe(user.email);
      });
    });

    test("should throw when not authenticated", async () => {
      const ctx = createTestContext();

      await expect(ctx.t.mutation(api.users.core.syncProfile, {})).rejects.toThrow("Not authenticated");
    });

    test("should throw when user not found in DB", async () => {
      const ctx = createTestContext();

      // Create identity without corresponding DB user
      const asUser = ctx.t.withIdentity({
        tokenIdentifier: gen.tokenIdentifier(),
        email: gen.email(),
      });

      await expect(asUser.mutation(api.users.core.syncProfile, { name: "Test" })).rejects.toThrow("Not authenticated");
    });
  });
});
