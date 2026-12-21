import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { PaginationOptions, PaginationResult } from "convex/server";
import type { IntegrationProvider } from "../../../lib/contracts/integrations";
import { isSameRepository } from "../../../lib/contracts/github";

type Ctx = QueryCtx | MutationCtx;

export type RepositoryIdentity = {
  organizationId: Id<"organizations">;
  provider: IntegrationProvider;
  host: string;
  providerRepositoryId: number;
};

export type RepositoryDetails = Pick<Doc<"integrationRepositories">, "owner" | "name" | "isPrivate" | "htmlUrl">;

export async function getRepositoryById(ctx: Ctx, id: Id<"integrationRepositories">): Promise<Doc<"integrationRepositories"> | null> {
  return ctx.db.get("integrationRepositories", id);
}

/** The link and repository among `links` that hold the named repository. */
export async function findLinkedRepository(
  ctx: Ctx,
  links: Doc<"integrationRepositoryLinks">[],
  pr: { owner: string; name: string }
): Promise<{ link: Doc<"integrationRepositoryLinks">; repository: Doc<"integrationRepositories"> } | null> {
  for (const link of links) {
    const repository = await getRepositoryById(ctx, link.repositoryId);
    if (repository && isSameRepository(repository, pr)) return { link, repository };
  }
  return null;
}

/** A repository id from a URL, or null when it names no repository row. */
export function normalizeRepositoryId(ctx: Ctx, id: string): Id<"integrationRepositories"> | null {
  return ctx.db.normalizeId("integrationRepositories", id);
}

/** Every tenant's copy of one provider repository, for webhook routing. */
export async function paginateRepositoriesByProviderIdentity(
  ctx: Ctx,
  identity: Omit<RepositoryIdentity, "organizationId">,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"integrationRepositories">>> {
  return ctx.db
    .query("integrationRepositories")
    .withIndex("by_provider_and_host_and_providerRepositoryId_and_organizationId", (q) =>
      q.eq("provider", identity.provider).eq("host", identity.host).eq("providerRepositoryId", identity.providerRepositoryId)
    )
    .paginate(paginationOpts);
}

/** Every tenant's repositories, for the reconciliation sweep. */
export async function paginateRepositories(
  ctx: Ctx,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"integrationRepositories">>> {
  return ctx.db.query("integrationRepositories").paginate(paginationOpts);
}

/** Insert or refresh the organization's copy; returns its id. */
/** The tenant's row for one provider repository, if it has one. */
export async function findRepositoryByIdentity(ctx: Ctx, identity: RepositoryIdentity): Promise<Doc<"integrationRepositories"> | null> {
  return ctx.db
    .query("integrationRepositories")
    .withIndex("by_provider_and_host_and_providerRepositoryId_and_organizationId", (q) =>
      q
        .eq("provider", identity.provider)
        .eq("host", identity.host)
        .eq("providerRepositoryId", identity.providerRepositoryId)
        .eq("organizationId", identity.organizationId)
    )
    .unique();
}

export async function upsertRepository(
  ctx: MutationCtx,
  identity: RepositoryIdentity,
  details: RepositoryDetails
): Promise<Id<"integrationRepositories">> {
  const existing = await findRepositoryByIdentity(ctx, identity);
  if (existing) {
    await ctx.db.patch("integrationRepositories", existing._id, details);
    return existing._id;
  }
  return ctx.db.insert("integrationRepositories", { ...identity, ...details, syncStatus: "importing", openCount: 0, closedCount: 0, issueOpenCount: 0, issueClosedCount: 0 });
}

export type RepositorySyncPatch = Partial<
  Pick<
    Doc<"integrationRepositories">,
    | "syncStatus"
    | "importPage"
    | "importedCount"
    | "leaseToken"
    | "leaseClaimedAt"
    | "lastSuccessAt"
    | "error"
    | "openCount"
    | "closedCount"
    | "countedThroughNumber"
    | "reconcileStartedAt"
    | "reconciledAt"
    | "history"
    | "historyRequest"
    | "issuesImportedAt"
    | "issueOpenCount"
    | "issueClosedCount"
    | "issueCountedThroughNumber"
    | "issueHistory"
    | "issueHistoryRequest"
    | "mergeStatusNotBefore"
  >
>;

/** Which closed history: PRs' or issues'. The sync target kind of the same name imports its pages. */
export type HistoryKind = "history" | "issueHistory";

type Progress = NonNullable<Doc<"integrationRepositories">["history"]>;
type Request = NonNullable<Doc<"integrationRepositories">["historyRequest"]>;

/** Each history's repository fields: its progress, and the page a job is importing. */
export const HISTORIES: Record<
  HistoryKind,
  {
    progress: (repository: Doc<"integrationRepositories">) => Progress | undefined;
    request: (repository: Doc<"integrationRepositories">) => Request | undefined;
    setProgress: (progress: Progress) => RepositorySyncPatch;
    /** Undefined clears it. */
    setRequest: (request: Request | undefined) => RepositorySyncPatch;
  }
> = {
  history: {
    progress: (repository) => repository.history,
    request: (repository) => repository.historyRequest,
    setProgress: (history) => ({ history }),
    setRequest: (historyRequest) => ({ historyRequest }),
  },
  issueHistory: {
    progress: (repository) => repository.issueHistory,
    request: (repository) => repository.issueHistoryRequest,
    setProgress: (issueHistory) => ({ issueHistory }),
    setRequest: (issueHistoryRequest) => ({ issueHistoryRequest }),
  },
};

/** Closed rows updated before this may be missing; a repository without history covers nothing yet. */
export function historyFloor(repository: Doc<"integrationRepositories">, kind: HistoryKind): number {
  const progress = HISTORIES[kind].progress(repository);
  if (progress?.complete) return -Infinity;
  return progress?.coveredThrough ?? Infinity;
}

/** The floor of a list over several repositories: the least-covered one, so a partly imported one leaves no gap in the order. */
export function listHistoryFloor(repositories: Doc<"integrationRepositories">[], kind: HistoryKind): number {
  return Math.max(-Infinity, ...repositories.map((repository) => historyFloor(repository, kind)));
}

export async function updateRepositorySync(ctx: MutationCtx, id: Id<"integrationRepositories">, patch: RepositorySyncPatch): Promise<void> {
  await ctx.db.patch("integrationRepositories", id, patch);
}

export async function deleteRepository(ctx: MutationCtx, id: Id<"integrationRepositories">): Promise<void> {
  await ctx.db.delete("integrationRepositories", id);
}
