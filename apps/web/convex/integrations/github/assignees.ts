import { ConvexError, v } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import { action, type ActionCtx } from "../../_generated/server";
import { errors } from "./errors";
import { writeAs } from "./accounts";
import { githubFetch, githubGraphql } from "./lib/github";
import { list as asList, normalizeIssue, record, str } from "./lib/parsers";
import { numberKindValidator, type IssueWriteFields, type NumberKind } from "./lib/validators";
import { assigneeValidator, type Assignee } from "../../lib/contracts/github";

// PR and issue assignees, read and written as the member's own Linked GitHub account (ADR 0012).

/** `kind` names what `number` is, so a write refreshes the right row; a PR without it. */
const target = { projectId: v.id("projects"), repositoryId: v.string(), number: v.number(), kind: v.optional(numberKindValidator) };
type Target = { projectId: Id<"projects">; repositoryId: string; number: number; kind?: NumberKind };
const options = { refused: errors.PULL_REQUEST_WRITE_REFUSED };

function toAssignee(raw: unknown): Assignee {
  const user = record(raw);
  return { login: str(user.login), avatarUrl: typeof user.avatar_url === "string" ? user.avatar_url : null };
}

/** GitHub's assignees after a write; it answers 200 even when it drops the change (an unassignable login, say). */
function assigneesAfter(answer: unknown, applied: (logins: string[]) => boolean): Assignee[] {
  const assignees = asList(record(answer).assignees ?? []).map(toAssignee);
  if (!applied(assignees.map((person) => person.login))) throw new ConvexError(errors.PULL_REQUEST_WRITE_REFUSED);
  return assignees;
}

/** An issue's stored row takes GitHub's assignees at once (`writeAs`'s `store`). */
function issueAssignees(answer: unknown): IssueWriteFields | null {
  const issue = normalizeIssue(answer);
  return issue && { assignees: issue.assignees, assigneeIds: issue.assigneeIds, providerUpdatedAt: issue.providerUpdatedAt };
}

/** One assignee write as the member: an issue's also patches its stored row, and each refreshes its own kind. */
function writeAssignees(ctx: ActionCtx, args: Target, write: (token: string, repository: string) => Promise<unknown>) {
  return writeAs(ctx, args, write, { ...options, refresh: true, kind: args.kind, store: args.kind === "issue" ? issueAssignees : undefined });
}

const ASSIGNABLE_USERS = `query($owner: String!, $name: String!, $query: String) {
  repository(owner: $owner, name: $name) { assignableUsers(query: $query, first: 20) { nodes { login avatar_url: avatarUrl } } }
}`;

/** The first 20 people GitHub can assign on the repository, matching `query` (login or name) when given. */
export const list = action({
  args: { ...target, query: v.optional(v.string()) },
  returns: v.array(assigneeValidator),
  handler: async (ctx, { query, ...args }): Promise<Assignee[]> =>
    writeAs(
      ctx,
      args,
      async (token, _repository, _githubUserId, { owner, name }) => {
        const data = record(await githubGraphql(token, ASSIGNABLE_USERS, { owner, name, query: query?.trim() || null }));
        return asList(record(record(data.repository).assignableUsers).nodes).map(toAssignee);
      },
      { ...options, kind: args.kind }
    ),
});

/** Assigns or unassigns one person, leaving the others; returns the assignees after. */
export const update = action({
  args: { ...target, login: v.string(), assigned: v.boolean() },
  returns: v.array(assigneeValidator),
  handler: async (ctx, { login, assigned, ...args }): Promise<Assignee[]> =>
    assigneesAfter(
      await writeAssignees(ctx, args, (token, repository) =>
        githubFetch(`${repository}/issues/${args.number}/assignees`, { token }, { method: assigned ? "POST" : "DELETE", body: { assignees: [login] } })
      ),
      (logins) => logins.includes(login) === assigned
    ),
});

/** Assign to nobody. */
export const clear = action({
  args: target,
  returns: v.array(assigneeValidator),
  handler: async (ctx, args): Promise<Assignee[]> =>
    assigneesAfter(
      await writeAssignees(ctx, args, (token, repository) => githubFetch(`${repository}/issues/${args.number}`, { token }, { method: "PATCH", body: { assignees: [] } })),
      (logins) => logins.length === 0
    ),
});
