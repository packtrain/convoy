/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";
import { errors } from "./errors";
import { normalizeArtifactSearch } from "./lib/normalize";
import { artifactContentCodec } from "../lib/contracts/taskDescription";


type TestConvex = ReturnType<typeof createTestContext>["t"];

const storedContent = (t: TestConvex, artifactId: Id<"artifacts">) =>
  t.run((run) => run.db.query("artifactContents").withIndex("by_artifact", (q) => q.eq("artifactId", artifactId)).unique());

describe("artifacts", () => {
  describe("listTaskArtifactsByTask", () => {
    test("returns empty for task without artifacts", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const artifacts = await asUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, {
        taskId: task._id,
      });

      expect(artifacts).toEqual([]);
    });

    test("returns empty for unauthenticated callers", async () => {
      const ctx = createTestContext();
      const { project, user, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const artifacts = await t.query(api.artifacts.artifacts.listTaskArtifactsByTask, {
        taskId: task._id,
      });

      expect(artifacts).toEqual([]);
    });

    test("returns empty for org member without project membership", async () => {
      const ctx = createTestContext();
      const { project, user, org, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "# Plan",
      });

      const otherUser = await ctx.user();
      await ctx.orgMember(org._id, otherUser._id, "member");
      const asOtherUser = ctx.asUser(otherUser);

      const artifacts = await asOtherUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, {
        taskId: task._id,
      });

      expect(artifacts).toEqual([]);
    });
  });

  // docs/specs/project-artifacts.md: team artifacts owned by the project, listed a page at a time.
  describe("project artifacts", () => {
    const page = { numItems: 20, cursor: null };

    test("a team document has no task, a derived preview, and lists without content", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "On a task", content: "x" });

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        projectId: project._id,
        name: "Runbook",
        content: "# Runbook\n\n## Deploy\n\n- [ ] Run **migrations** with [the script](https://x.dev)\n\n```sh\npnpm deploy\n```\n",
      });

      const stored = await t.run((run) => run.db.get("artifacts", artifactId));
      expect(stored).toMatchObject({ projectId: project._id, visibility: "team", fileName: "runbook.md" });
      expect(stored?.taskId).toBeUndefined();
      expect(stored?.preview).toBe("Deploy\nRun migrations with the script\npnpm deploy");

      const listed = await asUser.query(api.artifacts.artifacts.listProjectArtifacts, { projectId: project._id, paginationOpts: page });
      expect(listed.page.map((artifact) => artifact.name)).toEqual(["Runbook"]);
      expect(listed.page[0]).not.toHaveProperty("content");
      expect(listed.page[0].preview).toBe(stored?.preview);

      const full = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });
      expect(full?.content).toContain("## Deploy");
      // The task stays untouched: no count, no activity.
      expect((await t.run((run) => run.db.get("tasks", task._id)))?.artifactCount).toBe(1);
    });

    test("previews keep technical text, read CRLF, and never split a surrogate pair", async () => {
      const ctx = createTestContext();
      const { project, asUser, t } = await ctx.setupProject();
      const previewOf = async (content: string, contentType: "markdown" | "html" = "markdown", preview?: string) => {
        const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
          projectId: project._id,
          name: "Doc",
          content,
          contentType,
          ...(preview !== undefined && { preview }),
        });
        return (await t.run((run) => run.db.get("artifacts", artifactId)))?.preview;
      };

      expect(await previewOf("Use `API_BASE_URL` when 2 < 3 and 5 > 4.")).toBe("Use API_BASE_URL when 2 < 3 and 5 > 4.");
      expect(await previewOf('Returns Promise<Doc<"artifacts">> when a < b and c > d.')).toBe('Returns Promise<Doc<"artifacts">> when a < b and c > d.');
      expect(await previewOf("Cost is 2 * 3 * 4; config lives in ~/.convoy.")).toBe("Cost is 2 * 3 * 4; config lives in ~/.convoy.");
      // Raw HTML stays text, as the editor shows it.
      expect(await previewOf("**Bold** and _em_ and ~~gone~~ and <b>tag</b>")).toBe("Bold and em and gone and <b>tag</b>");
      expect(await previewOf("# Title\r\n\r\n```js\r\nrun()\r\n```\r\n| a | b |\r\n|---|---|\r\n| 1 | 2 |")).toBe("run()\na b\n1 2");
      // Code is literal: no tag, emphasis, or table cleanup inside spans or fences.
      expect(await previewOf("Use `Promise<Result>` and `Array<string>`.")).toBe("Use Promise<Result> and Array<string>.");
      expect(await previewOf("Use `__init__` or `__name__`")).toBe("Use __init__ or __name__");
      expect(await previewOf("```ts\nconst result = new Map<string, number>();\n| keep | pipes |\n---\n```\nAfter")).toBe(
        "const result = new Map<string, number>();\n| keep | pipes |\n---\nAfter"
      );
      // What the editor saves: escaped entities, code inside a link, a longer fence around a shorter one, code spacing.
      const saved = (markdown: string) => artifactContentCodec().serialize(artifactContentCodec().parse(markdown));
      expect(await previewOf(saved("Build & deploy when 1 < 2."))).toBe("Build & deploy when 1 < 2.");
      expect(await previewOf(saved("See [`routes.ts`](https://example.org/repo/routes.ts)"))).toBe("See routes.ts");
      expect(await previewOf(saved("````md\n```ts\nlet x: Array<string>\n```\n````"))).toBe("```ts\nlet x: Array<string>\n```");
      expect(await previewOf(saved('```py\nif x:\n    print("a  b")\n```'))).toBe('if x:\n    print("a  b")');
      // Convex rejects a lone surrogate, so a cut at 500 must not split one.
      const emoji = "\u{1F600}";
      expect(await previewOf(`${"a".repeat(499)}${emoji}`)).toBe("a".repeat(499));
      expect(await previewOf("<p>x</p>", "html", `${"a".repeat(499)}${emoji}`)).toBe("a".repeat(499));
    });

    test("takes at most one of taskId or projectId, and one of them outside a thread", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      await expect(asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Neither" })).rejects.toThrow(errors.ARTIFACT_TARGET_REQUIRED);
      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Both", taskId: task._id, projectId: project._id })
      ).rejects.toThrow(errors.ARTIFACT_TARGET_AMBIGUOUS);
    });

    test("HTML keeps the writer's preview until a new one; Markdown rejects one and re-derives on save", async () => {
      const ctx = createTestContext();
      const { project, asUser, t } = await ctx.setupProject();
      const htmlId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        projectId: project._id,
        name: "Report",
        content: "<h1>Report</h1>",
        contentType: "html",
        preview: `  ${"a".repeat(600)}  `,
      });
      const preview = async (id: Id<"artifacts">) => (await t.run((run) => run.db.get("artifacts", id)))?.preview;
      expect(await preview(htmlId)).toBe("a".repeat(500));

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: htmlId, content: "<p>v2</p>" });
      expect(await preview(htmlId)).toBe("a".repeat(500));
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: htmlId, preview: "Week 51 numbers" });
      expect(await preview(htmlId)).toBe("Week 51 numbers");

      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Doc", preview: "No" })
      ).rejects.toThrow(errors.ARTIFACT_PREVIEW_MARKDOWN);
      const docId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Doc", content: "one" });
      await expect(asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: docId, preview: "No" })).rejects.toThrow(
        errors.ARTIFACT_PREVIEW_MARKDOWN
      );
      await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId: docId, oldString: "one", newString: "two" });
      expect(await preview(docId)).toBe("two");
    });

    test("sorts, filters by type, and searches names on the server", async () => {
      vi.useFakeTimers();
      try {
        const ctx = createTestContext();
        const { project, asUser } = await ctx.setupProject();
        const create = async (name: string, contentType: "markdown" | "html" = "markdown") => {
          vi.advanceTimersByTime(1000);
          return asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name, contentType });
        };
        const betaId = await create("Beta plan");
        await create("Alpha report", "html");
        await create("Gamma plan");
        await create("api notes");
        vi.advanceTimersByTime(1000);
        await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: betaId, content: "edited" });
        const names = async (args: { sort?: "updatedAt" | "createdAt" | "name"; contentType?: "markdown" | "html"; search?: string; folderId?: null }) =>
          (await asUser.query(api.artifacts.artifacts.listProjectArtifacts, { projectId: project._id, paginationOpts: page, ...args })).page.map(
            (artifact) => artifact.name
          );

        expect(await names({})).toEqual(["Beta plan", "api notes", "Gamma plan", "Alpha report"]);
        expect(await names({ folderId: null, sort: "createdAt" })).toEqual(["api notes", "Gamma plan", "Alpha report", "Beta plan"]);
        // Name sorts case-insensitively.
        expect(await names({ folderId: null, sort: "name" })).toEqual(["Alpha report", "api notes", "Beta plan", "Gamma plan"]);
        // A page opened before folders sends those two without a folder. They have no index, so it lists by last update. A search ignores the sort.
        for (const sort of ["createdAt", "name"] as const) {
          expect(await names({ sort })).toEqual(await names({}));
          expect((await names({ sort, search: "plan" })).sort()).toEqual(["Beta plan", "Gamma plan"]);
        }
        expect(await names({ sort: "updatedAt" })).toEqual(await names({}));
        expect(await names({ contentType: "html" })).toEqual(["Alpha report"]);
        expect((await names({ search: "plan" })).sort()).toEqual(["Beta plan", "Gamma plan"]);
        expect(await names({ search: "plan", contentType: "html" })).toEqual([]);
        // A pasted title past Convex's 16-term limit still searches, on its first 16 terms.
        expect((await names({ search: `  plan ${"x ".repeat(20)}` })).sort()).toEqual(["Beta plan", "Gamma plan"]);
        expect(normalizeArtifactSearch(` a  ${"b ".repeat(20)}`)?.split(" ")).toHaveLength(16);
        // Convex splits on punctuation too, so a slug or path counts each word.
        const slug = Array.from({ length: 18 }, (_, i) => `name${i}`).join("-");
        expect(normalizeArtifactSearch(slug)).toBe(Array.from({ length: 16 }, (_, i) => `name${i}`).join(" "));
        expect(normalizeArtifactSearch("docs/specs/plan_v2.md")).toBe("docs specs plan v2 md");
        expect(normalizeArtifactSearch(" -- / ")).toBeUndefined();
        expect(await names({ search: "   " })).toEqual(["Beta plan", "api notes", "Gamma plan", "Alpha report"]);

        // The type filter pages through the stream: one row a page still yields every match, in order.
        const pagedNames: string[] = [];
        let cursor: string | null = null;
        for (let done = false; !done; ) {
          const result: { page: { name: string }[]; isDone: boolean; continueCursor: string } = await asUser.query(
            api.artifacts.artifacts.listProjectArtifacts,
            { projectId: project._id, contentType: "markdown", paginationOpts: { numItems: 1, cursor } }
          );
          pagedNames.push(...result.page.map((artifact) => artifact.name));
          done = result.isDone;
          cursor = result.continueCursor;
        }
        expect(pagedNames).toEqual(["Beta plan", "api notes", "Gamma plan"]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("non-members get nothing: an empty list, null on read, an error on write", async () => {
      const ctx = createTestContext();
      const { project, org, asUser } = await ctx.setupProject();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Secret" });
      const outsider = await ctx.user();
      await ctx.orgMember(org._id, outsider._id, "member");
      const asOutsider = ctx.asUser(outsider);

      const listed = await asOutsider.query(api.artifacts.artifacts.listProjectArtifacts, { projectId: project._id, paginationOpts: page });
      expect(listed.page).toEqual([]);
      expect(await asOutsider.query(api.artifacts.artifacts.getTaskArtifact, { artifactId })).toBeNull();
      await expect(asOutsider.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, name: "Mine" })).rejects.toThrow();
      await expect(
        asOutsider.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Mine" })
      ).rejects.toThrow();
    });

    test("updates, renames to a name another artifact has, and deletes", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      // File names aren't unique (docs/specs/task-artifacts.md#naming-rules).
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Notes" });
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Notes" });
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Draft" });

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, name: "Notes", content: "Body" });
      expect(await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId })).toMatchObject({
        fileName: "notes.md",
        content: "Body",
        preview: "Body",
      });
      await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId });
      expect(await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId })).toBeNull();
    });
  });

  // docs/specs/project-artifacts.md#permissions: a private artifact exists only for its owner and the owner's agents.
  describe("private artifacts", () => {
    const page = { numItems: 20, cursor: null };

    async function setupMembers() {
      const ctx = createTestContext();
      const setup = await ctx.setupProject();
      const { org, project } = setup;
      const member = await ctx.user();
      await ctx.orgMember(org._id, member._id, "member");
      await ctx.projectMember(project._id, member._id, "member");
      const admin = await ctx.user();
      await ctx.orgMember(org._id, admin._id, "admin");
      await ctx.projectMember(project._id, admin._id, "project-admin");
      return { ctx, ...setup, member, asMember: ctx.asUser(member), asAdmin: ctx.asUser(admin) };
    }

    test("another member's agent and an admin get not found on every path; the owner's agent reads, lists and comments", async () => {
      const { ctx, project, user, asUser, asMember, asAdmin } = await setupMembers();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        projectId: project._id,
        name: "Plan",
        content: "Secret steps",
        visibility: "private",
      });
      const expiresAt = Date.now() + 86_400_000;
      const { key: ownerKey } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt });
      const { key: memberKey } = await asMember.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt });

      expect(await ctx.mcpCall(ownerKey, "get_task_artifact", { artifactId })).toMatchObject({ name: "Plan", visibility: "private" });
      expect(await ctx.mcpCall(ownerKey, "list_task_artifacts", { projectId: project._id })).toMatchObject([{ _id: artifactId }]);
      const { commentId } = (await ctx.mcpCall(ownerKey, "create_artifact_comment", { artifactId, content: "Mine", anchorText: "Secret" })) as {
        commentId: Id<"artifactComments">;
      };
      // The member's comment from while it was Team, so update and remove reach the access check.
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, visibility: "team" });
      const memberComment = await asMember.mutation(api.artifacts.artifactComments.create, { artifactId, content: "Mine too" });
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, visibility: "private" });

      expect(await ctx.mcpCall(memberKey, "get_task_artifact", { artifactId })).toBeNull();
      expect(await ctx.mcpCall(memberKey, "list_task_artifacts", { projectId: project._id })).toEqual([]);
      await expect(ctx.mcpCall(memberKey, "create_artifact_comment", { artifactId, content: "Hi", anchorText: "Secret" })).rejects.toThrow(errors.ARTIFACT_NOT_FOUND);
      expect(await ctx.mcpCall(memberKey, "list_artifact_comments", { artifactId })).toEqual({ threads: [] });

      for (const as of [asMember, asAdmin]) {
        expect(await as.query(api.artifacts.artifacts.getTaskArtifact, { artifactId })).toBeNull();
        expect(await as.query(api.artifacts.artifacts.getTaskArtifactSafe, { artifactId })).toBeNull();
        for (const owner of ["anyone", "you", "sharedWithYou", "sharedByYou", "private", "team"] as const) {
          for (const search of [undefined, "plan"]) {
            const listed = await as.query(api.artifacts.artifacts.listProjectArtifacts, { projectId: project._id, owner, search, paginationOpts: page });
            expect(listed.page).toEqual([]);
          }
        }
        expect(await as.query(api.artifacts.artifactComments.listByArtifact, { artifactId })).toEqual([]);
        const denied = [
          () => as.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, name: "Mine" }),
          () => as.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "Secret", newString: "Open" }),
          () => as.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId }),
          () => as.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: task._id }),
          () => as.mutation(api.artifacts.artifactComments.create, { artifactId, content: "Hi" }),
          () => as.mutation(api.artifacts.artifactComments.reply, { parentId: commentId, content: "Hi" }),
          () => as.mutation(api.artifacts.artifactComments.setStatus, { commentIds: [commentId], status: "resolved" }),
          () => as.query(api.artifacts.artifactSync.getSnapshot, { id: artifactId }),
          () => as.mutation(api.artifacts.artifactComments.update, { commentId: memberComment, content: "Edited" }),
          () => as.mutation(api.artifacts.artifactComments.remove, { commentId: memberComment }),
        ];
        for (const call of denied) await expect(call()).rejects.toThrow(errors.ARTIFACT_NOT_FOUND);
      }
    });

    test("the owner filter lists team, own, others', and own private artifacts, with and without a search", async () => {
      vi.useFakeTimers();
      try {
        const { project, asUser, asMember } = await setupMembers();
        const create = async (as: typeof asUser, name: string, visibility: "private" | "team") => {
          vi.advanceTimersByTime(1000);
          return as.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name, visibility });
        };
        await create(asUser, "Ours doc", "team");
        await create(asMember, "Theirs doc", "team");
        await create(asUser, "Mine doc", "private");
        await create(asMember, "Hidden doc", "private");
        const names = async (as: typeof asUser, owner: "anyone" | "you" | "sharedWithYou" | "sharedByYou" | "private" | "team") => {
          const listed: string[] = [];
          let cursor: string | null = null;
          // One row a page, so merged ranges page across their boundary.
          for (let done = false; !done; ) {
            const result: { page: { name: string }[]; isDone: boolean; continueCursor: string } = await as.query(
              api.artifacts.artifacts.listProjectArtifacts,
              { projectId: project._id, owner, paginationOpts: { numItems: 1, cursor } }
            );
            listed.push(...result.page.map((artifact) => artifact.name));
            done = result.isDone;
            cursor = result.continueCursor;
          }
          return listed;
        };

        expect(await names(asUser, "anyone")).toEqual(["Mine doc", "Theirs doc", "Ours doc"]);
        expect(await names(asUser, "you")).toEqual(["Mine doc", "Ours doc"]);
        expect(await names(asUser, "sharedWithYou")).toEqual(["Theirs doc"]);
        expect(await names(asUser, "sharedByYou")).toEqual(["Ours doc"]);
        expect(await names(asUser, "private")).toEqual(["Mine doc"]);
        expect(await names(asUser, "team")).toEqual(["Theirs doc", "Ours doc"]);
        expect(await names(asMember, "anyone")).toEqual(["Hidden doc", "Theirs doc", "Ours doc"]);
        // A search is one page, whatever numItems says: your private matches, then the team's.
        const searched = async (owner: "anyone" | "you" | "sharedWithYou" | "sharedByYou" | "private") => {
          const result = await asUser.query(api.artifacts.artifacts.listProjectArtifacts, {
            projectId: project._id,
            owner,
            search: "doc",
            paginationOpts: { numItems: 1, cursor: null },
          });
          expect(result.isDone).toBe(true);
          return result.page.map((artifact) => artifact.name);
        };
        const anyone = await searched("anyone");
        expect(anyone[0]).toBe("Mine doc");
        expect(anyone.slice(1).sort()).toEqual(["Ours doc", "Theirs doc"]);
        expect(await searched("you")).toEqual(["Mine doc", "Ours doc"]);
        expect(await searched("sharedWithYou")).toEqual(["Theirs doc"]);
        expect(await searched("sharedByYou")).toEqual(["Ours doc"]);
        expect(await searched("private")).toEqual(["Mine doc"]);
      } finally {
        vi.useRealTimers();
      }
    });

    // The page's hook pins each page's end; a filtered page that outgrows its read budget splits inside that end.
    test("a pinned filtered page that splits still covers its whole range", async () => {
      const { project, user, member, asUser, t } = await setupMembers();
      const insert = (createdBy: Id<"users">, name: string, at: number) =>
        t.run((run) =>
          run.db.insert("artifacts", {
            projectId: project._id, visibility: "team", name, nameSortKey: name.toLowerCase(), fileName: `${name}.md`,
            contentType: "markdown", source: "user", createdBy, updatedBy: createdBy, createdAt: at, updatedAt: at,
          })
        );
      // 42 teammate rows, then 459 newer rows of the caller's that "Shared with you" reads past.
      for (let i = 0; i < 42; i++) await insert(member._id, `theirs-${String(i).padStart(2, "0")}`, 1_000 - i);
      for (let i = 0; i < 459; i++) await insert(user._id, `mine-${i}`, 10_000 + i);
      type Page = { page: { name: string }[]; isDone: boolean; continueCursor: string; splitCursor?: string | null; pageStatus?: string | null };
      const list = (paginationOpts: { numItems: number; cursor: string | null; endCursor?: string | null }): Promise<Page> =>
        asUser.query(api.artifacts.artifacts.listProjectArtifacts, { projectId: project._id, owner: "sharedWithYou", paginationOpts });

      const first = await list({ numItems: 40, cursor: null });
      expect(first.page).toHaveLength(40);
      // Two more rows the filter skips push the pinned reread past 500 reads.
      await insert(user._id, "mine-new-1", 20_000);
      await insert(user._id, "mine-new-2", 20_001);
      const reread = await list({ numItems: 40, cursor: null, endCursor: first.continueCursor });
      expect(reread.pageStatus).toBe("SplitRequired");
      // As the hook splits it: [start, split] and [split, end].
      const left = await list({ numItems: 40, cursor: null, endCursor: reread.splitCursor });
      const right = await list({ numItems: 40, cursor: reread.splitCursor!, endCursor: reread.continueCursor });
      const rest = await list({ numItems: 40, cursor: first.continueCursor });
      const names = [...left.page, ...right.page, ...rest.page].map((artifact) => artifact.name);
      expect(names).toEqual(Array.from({ length: 42 }, (_, i) => `theirs-${String(i).padStart(2, "0")}`));
    });

    test("only the owner switches a project artifact; comments stay through Team → Private → Team", async () => {
      const { ctx, project, user, asUser, asMember, t } = await setupMembers();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan", content: "Steps" });
      await asMember.mutation(api.artifacts.artifactComments.create, { artifactId, content: "Looks good" });
      const memberSees = async () => (await asMember.query(api.artifacts.artifacts.getTaskArtifact, { artifactId })) !== null;
      await expect(asMember.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, visibility: "private" })).rejects.toThrow(
        errors.ARTIFACT_VISIBILITY_OWNER_ONLY
      );
      // Naming the current visibility writes nothing, and a switch isn't an edit: neither moves "Last updated".
      const stamp = async () => {
        const row = await t.run((run) => run.db.get("artifacts", artifactId));
        return { updatedAt: row?.updatedAt, updatedBy: row?.updatedBy, visibility: row?.visibility };
      };
      const before = await stamp();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await asMember.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, visibility: "team" });
      expect(await stamp()).toEqual(before);

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, visibility: "private" });
      expect(await stamp()).toEqual({ ...before, visibility: "private" });
      expect(await memberSees()).toBe(false);
      expect(await asMember.query(api.artifacts.artifactComments.listByArtifact, { artifactId })).toEqual([]);
      expect(await asUser.query(api.artifacts.artifactComments.listByArtifact, { artifactId })).toHaveLength(1);
      // A teammate's "Plan" gets the same file name, so it can't hint at the private one.
      const memberPlanId = await asMember.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan" });
      const fileName = async (id: Id<"artifacts">) => (await t.run((run) => run.db.get("artifacts", id)))?.fileName;
      expect(await fileName(memberPlanId)).toBe("plan.md");

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, visibility: "team" });
      expect(await fileName(artifactId)).toBe("plan.md");
      expect(await memberSees()).toBe(true);
      expect(await asMember.query(api.artifacts.artifactComments.listByArtifact, { artifactId })).toMatchObject([{ content: "Looks good" }]);

      const task = await ctx.task(project._id, user._id);
      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Notes", visibility: "private" })
      ).rejects.toThrow(errors.ARTIFACT_PRIVATE_PROJECT_ONLY);
      const taskArtifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Notes", visibility: "team" });
      // `team` on a task artifact changes nothing, so it logs no edit.
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: taskArtifactId, visibility: "team" });
      await t.finishAllScheduledFunctions(() => {});
      const logs = await t.run((run) => run.db.query("taskActivityLogs").collect());
      expect(logs.map((log) => log.eventType)).toEqual(["artifact_added"]);
      await expect(asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: taskArtifactId, visibility: "private" })).rejects.toThrow(
        errors.ARTIFACT_PRIVATE_PROJECT_ONLY
      );
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: taskArtifactId }))?.visibility).toBeUndefined();
    });
  });

  describe("createTaskArtifact", () => {
    test("creates artifacts with .md filenames, the same one for the same name", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const firstId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Implementation Plan",
        content: "# Plan A",
      });

      const secondId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Implementation Plan",
        content: "# Plan B",
      });

      const first = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: firstId });
      const second = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: secondId });

      expect(first?.fileName).toBe("implementation-plan.md");
      expect(second?.fileName).toBe("implementation-plan.md");
      expect(secondId).not.toBe(firstId);
      expect([first?.content, second?.content]).toEqual(["# Plan A", "# Plan B"]);
      expect(first?.source).toBe("user");
      expect(first?.contentType).toBe("markdown");
    });

    test("creates html artifacts with .html filenames and stored contentType", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const firstId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Dashboard Preview",
        content: "<!doctype html><html><body>A</body></html>",
        contentType: "html",
      });

      const secondId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Dashboard Preview",
        content: "<!doctype html><html><body>B</body></html>",
        contentType: "html",
      });

      const first = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: firstId });
      const second = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: secondId });

      expect(first?.fileName).toBe("dashboard-preview.html");
      expect(second?.fileName).toBe("dashboard-preview.html");
      expect(first?.contentType).toBe("html");
    });

    test("html and markdown artifacts with the same name do not collide on fileName", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const markdownId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Report",
        contentType: "markdown",
      });
      const htmlId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Report",
        contentType: "html",
      });

      const markdown = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: markdownId });
      const html = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: htmlId });

      expect(markdown?.fileName).toBe("report.md");
      expect(html?.fileName).toBe("report.html");
    });

    test("stores source=agent when authenticated via apiKey", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const { key } = await asUser.mutation(api.apiKeys.core.create, {
        name: "Artifact Agent",
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      });

      const artifactId = await t.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Agent Review",
        content: "Looks good",
        runId: "run_123",
        apiKey: key,
      });

      const artifact = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });
      expect(artifact?.source).toBe("agent");
      expect(artifact?.runId).toBe("run_123");
    });

    test("hides out-of-scope artifacts from API key reads", async () => {
      const ctx = createTestContext();
      const { user, org, project, asUser, t } = await ctx.setupProject();
      const otherProject = await ctx.project(org._id, user._id, {
        name: "Other",
        alias: "OTHR",
      });
      const otherTask = await ctx.task(otherProject._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: otherTask._id,
        name: "Out of scope",
        content: "hidden",
      });
      const { key } = await asUser.mutation(api.apiKeys.core.create, {
        name: "Scoped",
        expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
        scope: {
          organizationId: org._id,
          projectIds: [project._id],
        },
      });

      const artifacts = await t.query(api.artifacts.artifacts.listTaskArtifactsByTask, {
        taskId: otherTask._id,
        apiKey: key,
      });
      const artifact = await t.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
        apiKey: key,
      });
      const safeArtifact = await t.query(api.artifacts.artifacts.getTaskArtifactSafe, {
        artifactId,
        apiKey: key,
      });

      expect(artifacts).toEqual([]);
      expect(artifact).toBeNull();
      expect(safeArtifact).toBeNull();
    });

    test("rejects out-of-scope artifact writes via API key", async () => {
      const ctx = createTestContext();
      const { user, org, project, asUser, t } = await ctx.setupProject();
      const otherProject = await ctx.project(org._id, user._id, {
        name: "Other",
        alias: "OTHR",
      });
      const otherTask = await ctx.task(otherProject._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: otherTask._id,
        name: "Out of scope",
        content: "alpha beta",
      });
      const { key } = await asUser.mutation(api.apiKeys.core.create, {
        name: "Scoped",
        expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
        scope: {
          organizationId: org._id,
          projectIds: [project._id],
        },
      });

      await expect(
        t.mutation(api.artifacts.artifacts.createTaskArtifact, {
          taskId: otherTask._id,
          name: "Blocked",
          content: "blocked",
          apiKey: key,
        })
      ).rejects.toThrow("Permission denied");

      await expect(
        t.mutation(api.artifacts.artifacts.updateTaskArtifact, {
          artifactId,
          content: "changed",
          apiKey: key,
        })
      ).rejects.toThrow("Permission denied");

      await expect(
        t.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
          artifactId,
          oldString: "alpha",
          newString: "gamma",
          apiKey: key,
        })
      ).rejects.toThrow("Permission denied");

      await expect(
        t.mutation(api.artifacts.artifacts.deleteTaskArtifact, {
          artifactId,
          apiKey: key,
        })
      ).rejects.toThrow("Permission denied");
    });

    test("rejects viewer writes", async () => {
      const ctx = createTestContext();
      const { project, user, org } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const viewer = await ctx.user();
      await ctx.orgMember(org._id, viewer._id, "member");
      await ctx.projectMember(project._id, viewer._id, "viewer");
      const asViewer = ctx.asUser(viewer);

      await expect(
        asViewer.mutation(api.artifacts.artifacts.createTaskArtifact, {
          taskId: task._id,
          name: "Viewer should fail",
        })
      ).rejects.toThrow();
    });
  });

  describe("updateTaskArtifact and deleteTaskArtifact", () => {
    test("updates artifact name/content and supports delete", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Initial Name",
        content: "Old content",
      });
      // The body lives in artifactContents so list reads stay small; the row carries its project.
      const created = await t.run((run) => run.db.get("artifacts", artifactId));
      expect(created?.projectId).toBe(project._id);
      expect(created).not.toHaveProperty("content");
      expect((await storedContent(t, artifactId))?.content).toBe("Old content");

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, {
        artifactId,
        name: "Updated Name",
        content: "New content",
      });

      const updated = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });

      expect(updated?.name).toBe("Updated Name");
      expect(updated?.fileName).toBe("updated-name.md");
      expect(updated?.content).toBe("New content");
      expect(await t.run((run) => run.db.get("artifacts", artifactId))).not.toHaveProperty("content");
      expect((await storedContent(t, artifactId))?.content).toBe("New content");

      vi.useFakeTimers();
      try {
        await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId });
        await t.finishAllScheduledFunctions(vi.runAllTimers);
      } finally {
        vi.useRealTimers();
      }
      expect(await storedContent(t, artifactId)).toBeNull();

      const deleted = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });
      expect(deleted).toBeNull();
    });

    test("renaming an html artifact keeps the .html extension and contentType", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Preview",
        content: "<p>hello</p>",
        contentType: "html",
      });

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, {
        artifactId,
        name: "Renamed Preview",
      });

      const updated = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });

      expect(updated?.fileName).toBe("renamed-preview.html");
      expect(updated?.contentType).toBe("html");
    });

    test("supports clearing runId with null", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const { key } = await asUser.mutation(api.apiKeys.core.create, {
        name: "Artifact Agent",
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      });

      const artifactId = await t.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Agent Review",
        runId: "run_123",
        apiKey: key,
      });

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, {
        artifactId,
        runId: null,
      });

      const updated = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });
      expect(updated?.runId).toBeUndefined();
    });

    test("allows update with only artifactId and refreshes updatedAt", async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
        const ctx = createTestContext();
        const { project, user, asUser } = await ctx.setupProject();
        const task = await ctx.task(project._id, user._id);

        const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
          taskId: task._id,
          name: "Initial",
          content: "Content",
        });
        const before = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });

        vi.setSystemTime(new Date("2026-01-01T00:00:01.000Z"));
        await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, {
          artifactId,
        });
        const after = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });

        expect(before).not.toBeNull();
        expect(after).not.toBeNull();
        if (!before || !after) {
          throw new Error("Expected artifact to exist before and after update");
        }
        expect(after.name).toBe(before.name);
        expect(after.content).toBe(before.content);
        expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("replaceInTaskArtifact", () => {
    test("replaces exactly one matching string and logs artifact_updated", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      // Activity logging is scheduled (runAfter(0)) via logArtifactActivity, so use
      // fake timers (active while the mutation schedules) and drain the
      // scheduled mutation before asserting on the log.
      vi.useFakeTimers();
      try {
        const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
          taskId: task._id,
          name: "Plan",
          content: "alpha beta gamma",
        });

        await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
          artifactId,
          oldString: "beta",
          newString: "delta",
        }).then((result) => expect(result).toEqual({ ok: true }));

        const updated = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
          artifactId,
        });
        expect(updated?.content).toBe("alpha delta gamma");

        await t.finishAllScheduledFunctions(vi.runAllTimers);

        const logs = await asUser.query(api.tasks.activity.listByTask, {
          taskId: task._id,
          paginationOpts: { numItems: 10, cursor: null },
        });
        const updateLog = logs.page.find((log) => log.eventType === "artifact_updated");
        expect(updateLog?.changeDetails).toEqual({
          type: "artifact",
          fileName: "plan.md",
          artifactId,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    test("treats replacement strings containing dollar patterns as literal content", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "cost is OLD today",
      });

      await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
        artifactId,
        oldString: "OLD",
        newString: "$& $$ $1",
      }).then((result) => expect(result).toEqual({ ok: true }));

      const updated = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });
      expect(updated?.content).toBe("cost is $& $$ $1 today");
    });

    test("replaces every matching string when replaceAll is true", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "one fish, two fish",
      });

      await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
        artifactId,
        oldString: "fish",
        newString: "cat",
        replaceAll: true,
      }).then((result) => expect(result).toEqual({ ok: true }));

      const updated = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });
      expect(updated?.content).toBe("one cat, two cat");
    });

    test("returns structured failures for zero matches and multiple matches without replaceAll", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "same same",
      });

      const missingResult = await asUser.mutation(
        api.artifacts.artifacts.replaceInTaskArtifact,
        {
          artifactId,
          oldString: "missing",
          newString: "found",
        }
      );
      const multipleResult = await asUser.mutation(
        api.artifacts.artifacts.replaceInTaskArtifact,
        {
          artifactId,
          oldString: "same",
          newString: "different",
        }
      );
      const artifact = await asUser.query(api.artifacts.artifacts.getTaskArtifact, {
        artifactId,
      });

      expect(missingResult).toEqual({
        ok: false,
        code: "old_string_not_found",
        message: "oldString was not found in artifact content",
      });
      expect(multipleResult).toEqual({
        ok: false,
        code: "multiple_matches",
        message:
          "oldString matches multiple locations; pass replaceAll to replace every occurrence",
      });
      expect(artifact?.content).toBe("same same");
    });

    test("rejects empty oldString; content past 200,000 characters is fine (Convex's 1 MB document limit is the bound)", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: `${"a".repeat(199_999)}b`,
      });

      await expect(
        asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
          artifactId,
          oldString: "",
          newString: "x",
        })
      ).rejects.toThrow(/oldString/);

      await expect(
        asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
          artifactId,
          oldString: "b",
          newString: "cc",
        })
      ).resolves.toEqual({ ok: true });
    });

    test("rejects viewer writes", async () => {
      const ctx = createTestContext();
      const { project, user, org, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "Initial",
      });

      const viewer = await ctx.user();
      await ctx.orgMember(org._id, viewer._id, "member");
      await ctx.projectMember(project._id, viewer._id, "viewer");
      const asViewer = ctx.asUser(viewer);

      await expect(
        asViewer.mutation(api.artifacts.artifacts.replaceInTaskArtifact, {
          artifactId,
          oldString: "Initial",
          newString: "Updated",
        })
      ).rejects.toThrow();
    });
  });
  describe("data: images (docs/specs/task-artifacts.md#images)", () => {
    test("create, update and replace reject a data: image in Markdown; HTML and plain text mentioning data: pass", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const dataImage = "![dot](data:image/png;base64,iVBORw0KGgo=)";

      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "A", content: `Intro\n\n${dataImage}` })
      ).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Ref", content: "![dot][d]\n\n[d]: data:image/png;base64,AA==" })
      ).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Notes",
        content: "The `data:` scheme. ![ok](/files/k17abc)",
      });
      await expect(asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: dataImage })).rejects.toThrow(
        errors.ARTIFACT_DATA_IMAGE
      );
      await expect(
        asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "/files/k17abc", newString: "data:image/png;base64,AA==" })
      ).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId }))?.content).toBe("The `data:` scheme. ![ok](/files/k17abc)");

      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Page",
        contentType: "html",
        content: '<img src="data:image/png;base64,AA==">',
      });
    });

    test("an escaped data\\: destination is a data: image too", async () => {
      const ctx = createTestContext();
      const { project, user, asUser } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "A", content: "![x](data\\:image/png;base64,AA==)" })
      ).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
      // URL parsing drops a tab inside the scheme.
      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "B", content: "![x](<da\tta:image/png;base64,AA==>)" })
      ).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
    });

    test("a data: image already stored doesn't block edits that keep it; adding another is refused", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Old", content: "Typo here" });
      const stored = "Typo here\n\n![old](data:image/png;base64,AA==)";
      await t.run(async (run) => {
        const row = await run.db.query("artifactContents").withIndex("by_artifact", (q) => q.eq("artifactId", artifactId)).unique();
        await run.db.patch("artifactContents", row!._id, { content: stored });
      });

      expect(await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "Typo", newString: "Fixed" })).toEqual({ ok: true });
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: `Intro\n\n${stored.replace("Typo", "Fixed")}` });
      await expect(
        asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "Intro", newString: "![new](data:image/gif;base64,R0==)" })
      ).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
    });
  });

  describe("artifactCount (OS-882)", () => {
    test("create increments the counter and delete decrements it clamped at zero", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const firstId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan A",
        content: "# A",
      });
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan B",
        content: "# B",
      });

      await t.run(async (runCtx) => {
        expect((await runCtx.db.get("tasks", task._id))?.artifactCount).toBe(2);
      });

      await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId: firstId });

      await t.run(async (runCtx) => {
        expect((await runCtx.db.get("tasks", task._id))?.artifactCount).toBe(1);
      });

      // Force a stale-zero counter: deleting must clamp, not go negative
      await t.run(async (runCtx) => {
        await runCtx.db.patch("tasks", task._id, { artifactCount: 0 });
      });
      const artifacts = await asUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, {
        taskId: task._id,
      });
      await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, {
        artifactId: artifacts[0]._id,
      });
      await t.run(async (runCtx) => {
        expect((await runCtx.db.get("tasks", task._id))?.artifactCount).toBe(0);
      });
    });

    test("create/delete do not bump the task's updatedAt and listByProject returns artifactCount", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "# Plan",
      });

      await t.run(async (runCtx) => {
        expect((await runCtx.db.get("tasks", task._id))?.updatedAt).toBe(task.updatedAt);
      });

      const tasks = await asUser.query(api.tasks.core.listByProject, { projectId: project._id });
      expect(tasks.find((item) => item._id === task._id)?.artifactCount).toBe(1);
    });
  });

  describe("moveTaskArtifact", () => {
    test("moves the artifact, keeps its fileName when the target has it too, and adjusts both counters", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const source = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: source._id,
        name: "Plan",
        content: "# Plan",
      });
      // Same name already on the target: file names aren't unique, so the move keeps it.
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: target._id,
        name: "Plan",
        content: "# Other plan",
      });

      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, {
        artifactId,
        taskId: target._id,
      });

      const artifact = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });
      expect(artifact?.taskId).toBe(target._id);
      expect(artifact?.fileName).toBe("plan.md");
      expect(artifact?.name).toBe("Plan");

      await t.run(async (runCtx) => {
        expect((await runCtx.db.get("tasks", source._id))?.artifactCount).toBe(0);
        expect((await runCtx.db.get("tasks", target._id))?.artifactCount).toBe(2);
        // Counters must not reorder updatedAt-sorted views.
        expect((await runCtx.db.get("tasks", target._id))?.updatedAt).toBe(target.updatedAt);
      });

      expect(
        await asUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, { taskId: source._id })
      ).toEqual([]);
    });

    // docs/specs/project-artifacts.md#moving. The task-to-task test above can't take a project end.
    test("moves a private project artifact into a task as Team, and back to the project as a Team artifact", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        projectId: project._id,
        name: "Plan",
        content: "# Plan\n\nfindings here",
        visibility: "private",
      });
      await asUser.mutation(api.artifacts.artifactComments.create, { artifactId, content: "Check this", anchorText: "findings" });
      // The same file name waits at each end; both moves keep it.
      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Plan" });
      const stored = () => t.run((run) => run.db.get("artifacts", artifactId));
      const state = () =>
        t.run(async (run) => ({
          artifactCount: (await run.db.get("tasks", task._id))?.artifactCount,
          commentTaskIds: (
            await run.db.query("artifactComments").withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", artifactId)).collect()
          ).map((comment) => comment.taskId ?? null),
        }));

      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: task._id });
      expect(await stored()).toMatchObject({ taskId: task._id, fileName: "plan.md" });
      expect(await stored()).not.toHaveProperty("visibility");
      expect(await state()).toEqual({ artifactCount: 2, commentTaskIds: [task._id] });

      await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan" });
      // Task artifacts from before OS-2860 have no sort key, and older ones a suffixed file name the move keeps.
      await t.run((run) => run.db.patch("artifacts", artifactId, { nameSortKey: undefined, fileName: "plan-2.md" }));
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: null });
      expect(await stored()).toMatchObject({ visibility: "team", fileName: "plan-2.md", nameSortKey: "plan" });
      expect(await stored()).not.toHaveProperty("taskId");
      expect(await state()).toEqual({ artifactCount: 1, commentTaskIds: [null] });
      const listed = await asUser.query(api.artifacts.artifacts.listProjectArtifacts, {
        projectId: project._id,
        owner: "team",
        paginationOpts: { numItems: 10, cursor: null },
      });
      expect(listed.page.map((artifact) => artifact._id)).toContain(artifactId);
      expect(await asUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, { taskId: task._id })).toHaveLength(1);
    });

    // The drop dialog's window: the confirm must not move it from an owner the user never saw.
    // The tests above send no expected source, which old callers keep doing.
    test("rejects a move whose source changed since the caller saw it, and changes nothing", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const shown = await ctx.task(project._id, user._id);
      const now = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: shown._id, name: "Plan" });
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: now._id });
      const before = await t.run((run) => run.db.get("artifacts", artifactId));

      for (const expectedTaskId of [shown._id, null]) {
        await expect(asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: null, expectedTaskId })).rejects.toThrow(
          errors.ARTIFACT_MOVED
        );
      }
      expect(await t.run((run) => run.db.get("artifacts", artifactId))).toEqual(before);
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: null, expectedTaskId: now._id });
      expect(await t.run((run) => run.db.get("artifacts", artifactId))).not.toHaveProperty("taskId");
    });

    test("re-anchors the artifact's comments to the target task", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const source = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: source._id,
        name: "Plan",
        content: "# Plan\n\nfindings here",
      });
      await asUser.mutation(api.artifacts.artifactComments.create, {
        artifactId,
        content: "Check this",
        anchorText: "findings",
      });

      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, {
        artifactId,
        taskId: target._id,
      });

      await t.run(async (runCtx) => {
        const comments = await runCtx.db
          .query("artifactComments")
          .withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", artifactId))
          .collect();
        expect(comments).toHaveLength(1);
        expect(comments[0].taskId).toBe(target._id);
      });
    });

    // A partial re-anchor is an access bug, not a slow read: `taskId` is the
    // permission anchor, and MAX_COMMENTS_PER_ARTIFACT caps one list query, not
    // the stored rows. So the move must cover every comment.
    test("re-anchors comments past the artifact-comments list cap", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const source = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: source._id,
        name: "Plan",
        content: "# Plan",
      });
      const overCap = 1001;
      await t.run(async (runCtx) => {
        for (let index = 0; index < overCap; index += 1) {
          await runCtx.db.insert("artifactComments", {
            artifactId,
            taskId: source._id,
            authorId: user._id,
            content: `Comment ${index}`,
            status: "open",
            createdAt: index,
            updatedAt: index,
            isEdited: false,
          });
        }
      });

      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, {
        artifactId,
        taskId: target._id,
      });

      await t.run(async (runCtx) => {
        const comments = await runCtx.db
          .query("artifactComments")
          .withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", artifactId))
          .collect();
        expect(comments).toHaveLength(overCap);
        expect(comments.every((comment) => comment.taskId === target._id)).toBe(true);
      });
    });

    test("no-ops when the artifact already belongs to the target task", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: task._id,
        name: "Plan",
        content: "# Plan",
      });

      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, {
        artifactId,
        taskId: task._id,
      });

      const artifact = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });
      expect(artifact?.fileName).toBe("plan.md");
      await t.run(async (runCtx) => {
        expect((await runCtx.db.get("tasks", task._id))?.artifactCount).toBe(1);
      });

      // Likewise a project artifact moved to the project.
      const projectArtifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Notes" });
      const before = await t.run((runCtx) => runCtx.db.get("artifacts", projectArtifactId));
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId: projectArtifactId, taskId: null });
      expect(await t.run((runCtx) => runCtx.db.get("artifacts", projectArtifactId))).toEqual(before);
    });

    test("rejects a target task in another project", async () => {
      const ctx = createTestContext();
      const { project, org, user, asUser } = await ctx.setupProject();
      const source = await ctx.task(project._id, user._id);
      const otherProject = await ctx.project(org._id, user._id);
      const target = await ctx.task(otherProject._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: source._id,
        name: "Plan",
        content: "# Plan",
      });

      await expect(
        asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, {
          artifactId,
          taskId: target._id,
        })
      ).rejects.toThrow("Tasks must be in the same workspace");

      const projectArtifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Notes" });
      await expect(
        asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId: projectArtifactId, taskId: target._id })
      ).rejects.toThrow("Tasks must be in the same workspace");
    });

    test("rejects a viewer without TASK_UPDATE", async () => {
      const ctx = createTestContext();
      const { project, org, user, asUser } = await ctx.setupProject();
      const source = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: source._id,
        name: "Plan",
        content: "# Plan",
      });

      const viewer = await ctx.user();
      await ctx.orgMember(org._id, viewer._id, "member");
      await ctx.projectMember(project._id, viewer._id, "viewer");

      await expect(
        ctx.asUser(viewer).mutation(api.artifacts.artifacts.moveTaskArtifact, {
          artifactId,
          taskId: target._id,
        })
      ).rejects.toThrow("Permission denied: task:update");
    });

    test("rejects a deleted target task", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const source = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, {
        taskId: source._id,
        name: "Plan",
        content: "# Plan",
      });

      await t.run(async (runCtx) => {
        await runCtx.db.patch("tasks", target._id, { isDeleted: true });
      });

      await expect(
        asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, {
          artifactId,
          taskId: target._id,
        })
      ).rejects.toThrow("Task not found");
    });
  });

  // docs/specs/agent-attribution.md: recorded on the artifact, shown on its activity entries.
  describe("attribution", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.stubEnv("THREAD_CONTEXT_SECRET", "test-thread-context-secret");
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    test("an agent's create, update, replace, move and delete are credited to the run; a member's later edit clears updatedAttribution", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);
      const { token: attributionToken, attribution } = await ctx.threadContext(user._id, project._id);

      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Plan", content: "one", attributionToken });
      const stored = () => t.run((runCtx) => runCtx.db.get("artifacts", artifactId));
      expect(await stored()).toMatchObject({ createdBy: user._id, createdAttribution: attribution, updatedAttribution: attribution });
      // Recorded, not shown: reads (and so MCP and `--json`) leave it out.
      const read = await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });
      const [listed] = await asUser.query(api.artifacts.artifacts.listTaskArtifactsByTask, { taskId: task._id });
      for (const row of [read, listed]) {
        expect(row).not.toHaveProperty("createdAttribution");
        expect(row).not.toHaveProperty("updatedAttribution");
      }
      // The web's read names the people, and the last write's agent for its avatar (docs/specs/project-artifacts.md#artifact-sidebar).
      const people = async () => {
        const safe = await asUser.query(api.artifacts.artifacts.getTaskArtifactSafe, { artifactId });
        return safe && { createdByUser: safe.createdByUser, updatedByUser: safe.updatedByUser };
      };
      const person = { name: user.name ?? "Unknown", avatarUrl: user.avatarUrl ?? null };
      expect(await people()).toEqual({ createdByUser: person, updatedByUser: { ...person, attribution } });

      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "two" });
      expect((await stored())?.updatedAttribution).toBeUndefined();
      expect(await people()).toEqual({ createdByUser: person, updatedByUser: person });
      expect((await stored())?.createdAttribution).toEqual(attribution);

      await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "two", newString: "three", attributionToken });
      expect((await stored())?.updatedAttribution).toEqual(attribution);

      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: target._id, attributionToken });
      // Out to the project and home again: one entry per task end.
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: null, attributionToken });
      expect((await stored())?.updatedAttribution).toEqual(attribution);
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: target._id, attributionToken });
      await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId, attributionToken });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const logs = await t.run((runCtx) => runCtx.db.query("taskActivityLogs").collect());
      // Scheduled log writes land in no fixed order.
      expect(logs).toHaveLength(8);
      const sorted = (rows: [unknown, string, unknown][]) =>
        rows.toSorted((a, b) => `${a[0]}${a[1]}${a[2] ? 1 : 0}`.localeCompare(`${b[0]}${b[1]}${b[2] ? 1 : 0}`));
      expect(sorted(logs.map((log) => [log.taskId, log.eventType, log.attribution ?? null] as [unknown, string, unknown]))).toEqual(sorted([
        [task._id, "artifact_added", attribution],
        [task._id, "artifact_updated", null],
        [task._id, "artifact_updated", attribution],
        [task._id, "artifact_removed", attribution],
        [target._id, "artifact_added", attribution],
        [target._id, "artifact_removed", attribution],
        [target._id, "artifact_removed", attribution],
        [target._id, "artifact_added", attribution],
      ]));
    });

    // docs/specs/project-artifacts.md#agent-defaults
    test("with no target, an agent's artifact goes on the thread's task, else it is a private artifact of the thread's project", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const profile = await ctx.cliProfile(user._id, project._id);
      const onTask = await ctx.cliThread(user._id, project._id, profile._id, { associatedTaskId: task._id });
      const { token: taskThread } = await ctx.threadContext(user._id, project._id, onTask._id);
      const { token: bareThread } = await ctx.threadContext(user._id, project._id);
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      const read = (artifactId: Id<"artifacts">) => asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId });

      const taskArtifact = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Plan", attributionToken: taskThread });
      expect(await read(taskArtifact)).toMatchObject({ taskId: task._id });
      const privateArtifact = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Notes", attributionToken: bareThread });
      expect(await read(privateArtifact)).toMatchObject({ projectId: project._id, visibility: "private" });
      expect(await read(privateArtifact)).not.toHaveProperty("taskId");
      const viaMcp = (await ctx.mcpCall(key, "create_task_artifact", { name: "Scratch" }, bareThread)) as Id<"artifacts">;
      expect(await read(viaMcp)).toMatchObject({ visibility: "private" });

      // The attached task deleted: the thread has no live task, so the artifact is private.
      await t.run((run) => run.db.patch("tasks", task._id, { isDeleted: true }));
      const afterDelete = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Later", attributionToken: taskThread });
      expect(await read(afterDelete)).toMatchObject({ visibility: "private" });
      // Another user's context proves nothing for this caller.
      const other = await ctx.user();
      const { token: othersThread } = await ctx.threadContext(other._id, project._id);
      await expect(asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Theirs", attributionToken: othersThread })).rejects.toThrow(
        errors.ARTIFACT_TARGET_REQUIRED
      );

      // A visibility without a target names no project.
      await expect(
        asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { name: "Shared", visibility: "team", attributionToken: bareThread })
      ).rejects.toThrow(errors.ARTIFACT_TARGET_REQUIRED);
    });

    test("the artifact and artifact comment MCP tools credit the run from the context header", async () => {
      const ctx = createTestContext();
      const { project, user, asUser, t } = await ctx.setupProject();
      const task = await ctx.task(project._id, user._id);
      const target = await ctx.task(project._id, user._id);
      const { token, attribution } = await ctx.threadContext(user._id, project._id);
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      const call = (name: string, args: Record<string, unknown>) => ctx.mcpCall(key, name, args, token);

      const artifactId = (await call("create_task_artifact", { taskId: task._id, name: "Plan", content: "one" })) as Id<"artifacts">;
      const { commentId } = (await call("create_artifact_comment", { artifactId, content: "Why?", anchorText: "one" })) as { commentId: Id<"artifactComments"> };
      const { commentId: replyId } = (await call("reply_to_artifact_comment", { commentId, content: "Because" })) as { commentId: Id<"artifactComments"> };
      await call("update_task_artifact", { artifactId, content: "two" });
      await call("replace_in_task_artifact", { artifactId, oldString: "two", newString: "three" });
      await call("move_task_artifact", { artifactId, taskId: target._id });
      const comments = await t.run((runCtx) => Promise.all([commentId, replyId].map((id) => runCtx.db.get("artifactComments", id))));
      expect(comments.map((comment) => comment?.attribution)).toEqual([attribution, attribution]);
      expect(await t.run((runCtx) => runCtx.db.get("artifacts", artifactId))).toMatchObject({ createdAttribution: attribution, updatedAttribution: attribution });
      await call("delete_task_artifact", { artifactId });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const logs = await t.run((runCtx) => runCtx.db.query("taskActivityLogs").collect());
      expect(logs.length).toBeGreaterThan(0);
      expect(logs.map((log) => log.attribution)).toEqual(logs.map(() => attribution));
    });
  });

  // docs/specs/project-artifacts.md#pins. No pin test existed; the Lists' pin tests are another domain.
  describe("pins", () => {
    async function setupPins() {
      const ctx = createTestContext();
      const setup = await ctx.setupProject();
      const { org, project } = setup;
      const member = await ctx.user();
      await ctx.orgMember(org._id, member._id, "member");
      await ctx.projectMember(project._id, member._id, "member");
      const viewer = await ctx.user();
      await ctx.orgMember(org._id, viewer._id, "member");
      await ctx.projectMember(project._id, viewer._id, "viewer");
      const outsider = await ctx.user();
      await ctx.orgMember(org._id, outsider._id, "member");
      const create = (name: string, visibility: "private" | "team" = "team") =>
        setup.asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name, content: name, visibility });
      return { ctx, ...setup, member, asMember: ctx.asUser(member), asViewer: ctx.asUser(viewer), asOutsider: ctx.asUser(outsider), create };
    }
    const pinnedNames = async (as: { query: TestConvex["query"] }, organizationId: Id<"organizations">) =>
      (await as.query(api.artifacts.artifacts.listPinnedArtifactsForOrganization, { organizationId })).map((entry) => ({
        projectId: entry.projectId,
        names: entry.artifacts.map((artifact) => artifact.name),
      }));

    test("a pin is team-wide and in pin order, isn't an edit, follows a rename, and members pin while viewers only see", async () => {
      vi.useFakeTimers();
      try {
        const { org, project, asUser, asMember, asViewer, asOutsider, t, create } = await setupPins();
        const plan = await create("Plan");
        const runbook = await create("Runbook");
        const before = await t.run((run) => run.db.get("artifacts", plan));

        vi.advanceTimersByTime(1000);
        await asUser.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: runbook });
        vi.advanceTimersByTime(1000);
        await asMember.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: plan });
        // Idempotent: a second pin keeps its place.
        vi.advanceTimersByTime(1000);
        await asMember.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: runbook });
        // Viewers make no writes (docs/specs/read-only-viewer-ux.md).
        await expect(asViewer.mutation(api.artifacts.artifacts.unpinArtifact, { artifactId: plan })).rejects.toThrow();
        await expect(asViewer.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: plan })).rejects.toThrow();

        const expected = [{ projectId: project._id, names: ["Runbook", "Plan"] }];
        expect(await pinnedNames(asUser, org._id)).toEqual(expected);
        expect(await pinnedNames(asViewer, org._id)).toEqual(expected);
        expect(await pinnedNames(asOutsider, org._id)).toEqual([]);
        expect(await pinnedNames(t, org._id)).toEqual([]);
        expect(await t.run((run) => run.db.get("artifacts", plan))).toEqual(before);

        await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: plan, name: "Launch plan" });
        expect(await pinnedNames(asUser, org._id)).toEqual([{ projectId: project._id, names: ["Runbook", "Launch plan"] }]);

        await asMember.mutation(api.artifacts.artifacts.unpinArtifact, { artifactId: runbook });
        await asMember.mutation(api.artifacts.artifacts.unpinArtifact, { artifactId: runbook });
        expect(await pinnedNames(asUser, org._id)).toEqual([{ projectId: project._id, names: ["Launch plan"] }]);
        await expect(asOutsider.mutation(api.artifacts.artifacts.unpinArtifact, { artifactId: plan })).rejects.toThrow();

        // An archived project leaves the sidebar, so it has no entry and the UI shows no pin controls; its pins come back with it.
        await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });
        expect(await pinnedNames(asUser, org._id)).toEqual([]);
        await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: false });
        expect(await pinnedNames(asUser, org._id)).toEqual([{ projectId: project._id, names: ["Launch plan"] }]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("task artifacts and private artifacts can't be pinned, and a project holds 20 pins", async () => {
      const { ctx, project, user, asUser, asMember, create } = await setupPins();
      const task = await ctx.task(project._id, user._id);
      const onTask = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "On a task" });
      await expect(asUser.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: onTask })).rejects.toThrow(errors.ARTIFACT_PIN_PROJECT_ONLY);
      const secret = await create("Secret", "private");
      await expect(asUser.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: secret })).rejects.toThrow(errors.ARTIFACT_PIN_PRIVATE);
      await expect(asMember.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: secret })).rejects.toThrow(errors.ARTIFACT_NOT_FOUND);

      for (let index = 0; index < 20; index += 1) {
        await asUser.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: await create(`Doc ${index}`) });
      }
      await expect(asUser.mutation(api.artifacts.artifacts.pinArtifact, { artifactId: await create("One more") })).rejects.toThrow(
        errors.artifactPinLimit(20)
      );
    });

    test("Team to Private, a move into a task, and a delete remove the pin", async () => {
      const { ctx, org, project, user, asUser, t, create } = await setupPins();
      const plan = await create("Plan");
      const runbook = await create("Runbook");
      const notes = await create("Notes");
      const task = await ctx.task(project._id, user._id);
      for (const artifactId of [plan, runbook, notes]) await asUser.mutation(api.artifacts.artifacts.pinArtifact, { artifactId });

      // With an edit in the same call, too.
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: plan, visibility: "private", name: "My plan" });
      await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId: runbook, taskId: task._id });
      await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId: notes });

      // Every readable project has an entry, pinned or not: a missing one means archived.
      expect(await pinnedNames(asUser, org._id)).toEqual([{ projectId: project._id, names: [] }]);
      expect(await t.run((run) => run.db.query("artifactPins").collect())).toEqual([]);
    });
  });

  // docs/specs/project-artifacts.md#versions. Live-doc writes and snapshot sessions are in artifactSync.test.ts.
  describe("versions", () => {
    const page = { numItems: 50, cursor: null };
    const versionsOf = async (client: ReturnType<ReturnType<typeof createTestContext>["asUser"]>, artifactId: Id<"artifacts">) =>
      (await client.query(api.artifacts.artifacts.listArtifactVersions, { artifactId, paginationOpts: page })).page;

    async function setupAgent() {
      const ctx = createTestContext();
      const setup = await ctx.setupProject();
      const { key } = await setup.asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      return { ctx, ...setup, key };
    }

    test("an agent rewrite keeps what it replaced; restoring that brings it back as a new version, and the current version restores nothing", async () => {
      const { ctx, project, user, asUser, t, key } = await setupAgent();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan", content: "mine" });
      expect(await versionsOf(asUser, artifactId)).toMatchObject([{ reason: "edit", createdBy: user._id, name: "Plan", authorName: user.name }]);

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "agent's", apiKey: key });
      await t.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "agent's", newString: "agent's again", apiKey: key });
      const [second, first, mine] = await versionsOf(asUser, artifactId);
      expect([second.reason, first.reason, mine.reason]).toEqual(["agent", "agent", "edit"]);
      const read = (versionId: Id<"artifactVersions">) => asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId });
      expect(await read(mine._id)).toMatchObject({ content: "mine", version: { _id: mine._id, reason: "edit" } });
      expect((await read(first._id))?.content).toBe("agent's");
      // The newest has no body: it is the current content.
      expect((await read(second._id))?.content).toBe("agent's again");
      // MCP lists the same versions and reads one by versionId.
      expect(await ctx.mcpCall(key, "list_task_artifact_versions", { artifactId })).toMatchObject([{ _id: second._id }, { _id: first._id }, { _id: mine._id }]);
      expect(await ctx.mcpCall(key, "get_task_artifact", { artifactId, versionId: mine._id })).toMatchObject({ content: "mine", version: { reason: "edit" } });

      expect(await asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId, versionId: mine._id })).toBe(true);
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId }))?.content).toBe("mine");
      const afterRestore = await versionsOf(asUser, artifactId);
      expect(afterRestore.map((version) => version.reason)).toEqual(["restore", "agent", "agent", "edit"]);
      expect((await read(second._id))?.content).toBe("agent's again");

      expect(await asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId, versionId: afterRestore[0]._id })).toBe(false);
      expect(await versionsOf(asUser, artifactId)).toHaveLength(4);
    });

    test("a rename alone writes no version; a closed version keeps the name it had", async () => {
      const { project, asUser, t, key } = await setupAgent();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan", content: "one" });
      await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, name: "Plan v2" });
      const [current] = await versionsOf(asUser, artifactId);
      expect(await versionsOf(asUser, artifactId)).toHaveLength(1);
      // The current version is named as the artifact is now.
      expect(current.name).toBe("Plan v2");
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: current._id }))?.name).toBe("Plan v2");

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, name: "Plan v3", content: "two", apiKey: key });
      expect((await versionsOf(asUser, artifactId)).map((version) => version.name)).toEqual(["Plan v3", "Plan v2"]);
    });

    test("an empty artifact saved before versions existed keeps its empty state as the first version", async () => {
      const { project, asUser, t, key } = await setupAgent();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Old" });
      await t.run(async (run) => {
        for (const version of await run.db.query("artifactVersions").collect()) await run.db.delete("artifactVersions", version._id);
      });

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "new", apiKey: key });

      const [, legacy] = await versionsOf(asUser, artifactId);
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: legacy._id }))?.content).toBe("");
    });

    test("an artifact saved before versions existed keeps its content as the first version, by its last writer", async () => {
      const { project, user, asUser, t, key } = await setupAgent();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Old", content: "legacy" });
      await t.run(async (run) => {
        for (const version of await run.db.query("artifactVersions").collect()) await run.db.delete("artifactVersions", version._id);
      });
      const updatedAt = (await t.run((run) => run.db.get("artifacts", artifactId)))!.updatedAt;

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "new", apiKey: key });

      const [agent, legacy] = await versionsOf(asUser, artifactId);
      expect(agent.reason).toBe("agent");
      expect(legacy).toMatchObject({ reason: "edit", createdBy: user._id, createdAt: updatedAt });
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: legacy._id }))?.content).toBe("legacy");
    });

    test("versions follow read access; restore needs edit access, a live task, and a version of this artifact", async () => {
      const { ctx, org, project, user, asUser } = await setupAgent();
      const member = await ctx.user();
      await ctx.orgMember(org._id, member._id, "member");
      await ctx.projectMember(project._id, member._id, "member");
      const viewer = await ctx.user();
      await ctx.orgMember(org._id, viewer._id, "member");
      await ctx.projectMember(project._id, viewer._id, "viewer");
      const asMember = ctx.asUser(member);
      const asViewer = ctx.asUser(viewer);
      const secret = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Secret", content: "x", visibility: "private" });
      const team = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Team", content: "y" });
      const [secretVersion] = await versionsOf(asUser, secret);
      const [teamVersion] = await versionsOf(asUser, team);

      expect(await versionsOf(asMember, secret)).toEqual([]);
      expect(await asMember.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: secret, versionId: secretVersion._id })).toBeNull();
      await expect(asMember.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: secret, versionId: secretVersion._id })).rejects.toThrow(errors.ARTIFACT_NOT_FOUND);
      expect(await versionsOf(asViewer, team)).toHaveLength(1);
      await expect(asViewer.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: team, versionId: teamVersion._id })).rejects.toThrow("Permission denied");
      // Another artifact's version reads as missing and doesn't restore.
      expect(await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: team, versionId: secretVersion._id })).toBeNull();
      await expect(asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: team, versionId: secretVersion._id })).rejects.toThrow(
        errors.ARTIFACT_VERSION_NOT_FOUND
      );

      const task = await ctx.task(project._id, user._id, { isArchived: true });
      const archived = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Archived", content: "z" });
      const [archivedVersion] = await versionsOf(asUser, archived);
      await expect(asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: archived, versionId: archivedVersion._id })).rejects.toThrow(
        errors.ARTIFACT_ARCHIVED_READ_ONLY
      );
    });

    test("restoring a version whose content matches the current content changes nothing and says so", async () => {
      const { ctx, project, user, asUser, t, key } = await setupAgent();
      const task = await ctx.task(project._id, user._id);
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Plan", content: "A" });
      const updates = async () => {
        vi.useFakeTimers();
        try {
          await t.finishAllScheduledFunctions(vi.runAllTimers);
        } finally {
          vi.useRealTimers();
        }
        return (await t.run((run) => run.db.query("taskActivityLogs").collect())).filter((log) => log.eventType === "artifact_updated").length;
      };
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "B", apiKey: key });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "A", apiKey: key });
      const before = await t.run((run) => run.db.get("artifacts", artifactId));
      const [, , first] = await versionsOf(asUser, artifactId);
      const logged = await updates();

      expect(await asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId, versionId: first._id })).toBe(false);

      expect(await versionsOf(asUser, artifactId)).toHaveLength(3);
      expect(await t.run((run) => run.db.get("artifacts", artifactId))).toEqual(before);
      expect(await updates()).toBe(logged);
    });

    test("a closed version whose body is missing reads as missing and doesn't restore", async () => {
      const { project, asUser, t, key } = await setupAgent();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan", content: "one" });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "two", apiKey: key });
      const [, first] = await versionsOf(asUser, artifactId);
      await t.run(async (run) => {
        for (const body of await run.db.query("artifactVersionContents").collect()) await run.db.delete("artifactVersionContents", body._id);
      });

      expect(await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: first._id })).toBeNull();
      await expect(asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId, versionId: first._id })).rejects.toThrow(
        errors.ARTIFACT_VERSION_NOT_FOUND
      );
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId }))?.content).toBe("two");
    });

    test("restore refuses a version that would bring back a data: image, and restores HTML", async () => {
      const { project, asUser, t, key } = await setupAgent();
      const markdown = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Old", content: "x" });
      // Stored before the data: rule existed.
      await t.run(async (run) => {
        const row = await run.db.query("artifactContents").withIndex("by_artifact", (q) => q.eq("artifactId", markdown)).unique();
        await run.db.patch("artifactContents", row!._id, { content: "![a](data:image/png;base64,AAAA)" });
      });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: markdown, content: "clean", apiKey: key });
      const [, withImage] = await versionsOf(asUser, markdown);
      await expect(asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: markdown, versionId: withImage._id })).rejects.toThrow(
        errors.ARTIFACT_DATA_IMAGE
      );

      const html = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Report", content: "<p>one</p>", contentType: "html" });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: html, content: "<p>two</p>", apiKey: key });
      const [, one] = await versionsOf(asUser, html);
      await asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: html, versionId: one._id });
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId: html }))?.content).toBe("<p>one</p>");
    });

    test("deleting an artifact, or its task for good, deletes its versions and their bodies", async () => {
      const { ctx, project, user, asUser, t, key } = await setupAgent();
      const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { projectId: project._id, name: "Plan", content: "one" });
      // More versions than one delete batch holds, so the cleanup has to reschedule itself.
      for (let write = 0; write < 9; write++) {
        await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: `v${write}`, apiKey: key });
      }
      expect(await t.run((run) => run.db.query("artifactVersionContents").collect())).toHaveLength(9);

      await asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId });
      const task = await ctx.task(project._id, user._id);
      const onTask = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "On task", content: "a" });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: onTask, content: "b", apiKey: key });
      await t.mutation(internal.tasks.core.permanentlyDelete, { taskId: task._id });

      // The artifact goes at once; its history in later batches, so a long one can't exceed a transaction's reads.
      expect(await t.run((run) => run.db.get("artifacts", artifactId))).toBeNull();
      expect((await t.run((run) => run.db.query("artifactVersions").collect())).length).toBeGreaterThan(0);
      vi.useFakeTimers();
      try {
        await t.finishAllScheduledFunctions(vi.runAllTimers);
      } finally {
        vi.useRealTimers();
      }
      expect(await t.run((run) => run.db.query("artifactVersions").collect())).toEqual([]);
      expect(await t.run((run) => run.db.query("artifactVersionContents").collect())).toEqual([]);
    });
  });
});
