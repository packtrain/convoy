import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  statusValidator,
  costMetadataValidator,
  taskTableColumnValidator,
  projectViewModeValidator,
  boardGroupByValidator,
  listGroupByValidator,
  boardRowGroupByValidator,
  priorityValidator,
  orgRoleValidator,
  projectRoleValidator,
  invitationStatusValidator,
  invitationRoleValidator,
  cliTypeValidator,
  cliEffortValidator,
  cliModelValidator,
  memoryPressureValidator,
  availableCliValidator,
  cliThreadStatusValidator,
  cliThreadProcessingStateValidator,
  cliThreadKindValidator,
  cliThreadAggregateStatusValidator,
  cliThreadWatchStatusValidator,
  cliMessageStatusValidator,
  cliMessageContextValidator,
  cliMessageAttachmentValidator,
  cliMessageArtifactValidator,
  checkResultStatusValidator,
  cliMessageRoleValidator,
  cliMessageSentByValidator,
  cliMessageThreadSenderValidator,
  threadSubscriberValidator,
  cliScheduledMessageSenderValidator,
  cliRunDiffSummaryValidator,
  cliScriptRequestValidator,
  cliScriptResultValidator,
  cliNormalizedEventValidator,
  cliInteractionKindValidator,
  cliInteractionStatusValidator,
  cliThreadWorktreeValidator,
  cliThreadForkedFromValidator,
  cliThreadPullRequestValidator,
  cliThreadRepoBranchValidator,
  cliThreadRepoPullRequestValidator,
  cliThreadMetadataValidator,
  cliThreadStreamMetadataValidator,
  cliWorktreeOpKindValidator,
  cliHistoryScopeValidator,
  cliWorktreeOpStatusValidator,
  cliLoginRequestStatusValidator,
  apiKeyKindValidator,
  environmentLoadLevelValidator,
  environmentLoadValidator,
  environmentModeValidator,
  environmentWorktreeCleanupValidator,
  oversizedWorktreeValidator,
  setupRequestStatusValidator,
  setupSourceValidator,
  threadSortByValidator,
  sectionHeaderStyleValidator,
  sectionColorStyleValidator,
  apiKeyStoredScopeValidator,
  cliFavoriteComboValidator,
  cliCatalogModelValidator,
  codexModelStateValidator,
  cliProfilePathKindValidator,
  cliWorktreeLastCommitValidator,
  cliRunFailureReasonValidator,
  cliKeyUsageLimitValidator,
} from "./lib/contracts/validators";
import { attributionValidator } from "./lib/contracts/attribution";
import { threadAgentFilesValidator } from "./lib/contracts/agentFiles";
import { taskExternalLinkValidator } from "./lib/contracts/taskExternalLinks";
import { occurrenceOfValidator, recurrenceLastRunValidator, recurrencePrecheckFields, recurrenceRuleValidator, recurrenceThreadValidator, taskRecurrenceSummaryValidator } from "./lib/contracts/recurrences";
import { agentThreadWorkEntryValidator } from "./lib/contracts/agentThreadWork";
import { codexUsageCursorValidator, costModelUsageValidator } from "./lib/contracts/costUsage";
import { projectAgentAutomationValidator } from "./lib/contracts/projectAgentAutomation";
import { workflowDefinitionValidator } from "./lib/contracts/workflowDefinition";
import {
  composerContentValidator,
} from "./lib/contracts/composerContent";
import {
  laneHoldValidator,
  resolvedExecutionValidator,
  runSelectionValidator,
  workflowRunStatusValidator,
  workflowRunStepStatusValidator,
} from "./lib/contracts/workflowRuns";
import { skillScopeValidator, skillSourceValidator } from "./lib/contracts/skills";
import { defaultListValidator, pinnedSystemTaskListValidator } from "@/lib/task-lists/system-lists";
import {
  eventTypeValidator,
  changeDetailsValidator,
} from "./lib/contracts/taskActivity";
import { appEventValidator, eventSubjectValidator } from "./lib/contracts/appEvents";
import {
  automationPrecheckValidator,
  automationActionValidator,
  automationLastRunValidator,
  automationMissingValidator,
  automationRunAboutValidator,
  automationRoundsValidator,
  automationRunAsValidator,
  automationRunOutcomeValidator,
  automationQueuedEventValidator,
  projectGrantActionValidator,
  projectGrantIntegrationValidator,
  projectGrantResourceValidator,
  automationRunWindowValidator,
  automationChange,
  automationSkipReasonValidator,
  madeFromValidator,
  automationTriggerValidator,
} from "./lib/contracts/automations";
import { alwaysAllowed, approvalStatus, approvalTool, callOutcome, catalogEvent, chosenTool, connectionRoute, credentialKind, gatewayMode, catalogService, serviceAccess, integrationProviderValidator, integrationSetupStatusValidator, namedResource, sealedCredential, serviceWorkspace } from "./lib/contracts/integrations";
import {
  attachedIssueValidator,
  attachedPullRequestValidator,
  pullRequestChecksRunValidator,
  guideChangesValidator,
  guideStatusValidator,
  guideStepValidator,
  mergeStatusValidator,
  normalizedPullRequestValidator,
  normalizedIssueValidator,
  trackedTaskValidator,
  linkedPullRequestValidator,
  repositoryLinkStatusValidator,
  linkedAccountStatusValidator,
  repositorySyncStatusValidator,
} from "./lib/contracts/github";
import {
  notificationTypeValidator,
  notificationChannelValidator,
  notificationSnapshotValidator,
} from "./lib/contracts/notifications";
/** Fields both environment scopes share. */
const environmentFields = {
  name: v.string(),
  hostname: v.optional(v.string()),
  mode: environmentModeValidator,
  // Changes only on the first accepted heartbeat and the offline sweep, like `cliSessions.isOnline`.
  isOnline: v.optional(v.boolean()),
  // Last heartbeat, stamped by the offline sweep.
  lastSeenAt: v.optional(v.number()),
  // Written only when it changes; absent while offline or not measured (docs/specs/cli-environment-load.md).
  loadLevel: v.optional(environmentLoadLevelValidator),
  // The service process holding the environment; a different live one is a conflict.
  serviceInstanceId: v.optional(v.string()),
  // Idle worktree cleanup (docs/specs/cli-worktrees.md#automatic-cleanup); absent is the scope's default.
  worktreeCleanup: v.optional(environmentWorktreeCleanupValidator),
  createdAt: v.number(),
  isDeleted: v.boolean(),
  deletedAt: v.optional(v.number()),
};

export default defineSchema({
  connectorConnections: defineTable({
    owner: v.union(
      v.object({ kind: v.literal("project"), projectId: v.id("projects") }),
      v.object({ kind: v.literal("organization"), organizationId: v.id("organizations") }),
      v.object({ kind: v.literal("personal"), userId: v.id("users") }),
    ),
    projectId: v.id("projects"), provider: v.string(), name: v.string(),
    kind: credentialKind, resources: v.array(v.string()),
    // Absent on a gateway-backed connection, whose credential stays at the gateway.
    sealed: v.optional(sealedCredential),
    native: v.optional(v.boolean()), agent: v.optional(v.boolean()),
    route: v.optional(connectionRoute),
    // The reads an admin turned on for agents, instead of `agent`, on a gateway-backed connection.
    operations: v.optional(v.array(v.string())),
    // The tools an admin turned on that can change data. Each run of one needs an approval, unless it is in `always`.
    writes: v.optional(v.array(v.string())),
    // The `writes` that run without asking, and who said so (docs/specs/connectors.md#ask-run-or-refuse).
    always: v.optional(v.array(v.object({ ...alwaysAllowed.fields, by: v.id("users") }))),
    identity: v.optional(namedResource), options: v.optional(v.array(namedResource)),
    // Set when the grant is the whole account and its tools come from the gateway's catalog.
    access: v.optional(serviceAccess),
    // Absent on rows created before OS-3135.
    connectedBy: v.optional(v.id("users")),
    // Tools that were turned off with more permissions than one transaction deletes: those given until then are over (docs/specs/connectors.md#ending-many-permissions).
    ended: v.optional(v.array(v.object({ operation: v.string(), until: v.number() }))),
  })
    .index("by_project", ["projectId"])
    .index("by_route_gatewayAccountId_and_projectId", ["route.gatewayAccountId", "projectId"]),
  // An organization's credential for an intermediary (docs/specs/connectors.md#gateway-accounts).
  gatewayAccounts: defineTable({
    organizationId: v.id("organizations"), provider: v.literal("composio"),
    // How it was added. It works only in that mode, so fixture data never reaches the service.
    mode: gatewayMode,
    name: v.string(), identity: namedResource, keyHint: v.string(),
    // Absent once disconnected; the row then only names the route of blocked connections.
    sealed: v.optional(sealedCredential),
    // Set when a call finds the key refused, cleared by a replacement key.
    rejected: v.boolean(),
    // Counts replacements, so a late failure of an older key can't reject the current one.
    keyVersion: v.number(),
    projectIds: v.array(v.id("projects")),
    // The secret that signs its events, since the first one was turned on (docs/specs/connectors.md#receiving-an-event).
    webhook: v.optional(sealedCredential),
  }).index("by_organizationId", ["organizationId"]),
  gatewayAudit: defineTable({
    gatewayAccountId: v.id("gatewayAccounts"), organizationId: v.id("organizations"),
    userId: v.id("users"), operation: v.string(),
    added: v.optional(v.array(v.id("projects"))), removed: v.optional(v.array(v.id("projects"))),
  }),
  // One admin's sign-in through a gateway, until it becomes a connection (docs/specs/connectors.md#composio).
  connectorSetups: defineTable({
    projectId: v.id("projects"), userId: v.id("users"), gatewayAccountId: v.id("gatewayAccounts"),
    service: v.string(),
    stateHash: v.string(), expiresAt: v.number(),
    accountId: v.optional(v.string()),
    workspace: v.optional(serviceWorkspace),
    access: v.optional(serviceAccess),
  }),
  // The services each gateway account can connect (docs/specs/connectors.md#the-catalog).
  // ponytail: one document per account, up to 1 MB. 196 services take about 100 KB; split it if the catalog grows tenfold.
  gatewayCatalogs: defineTable({
    gatewayAccountId: v.id("gatewayAccounts"), syncedAt: v.number(), services: v.array(catalogService),
  }).index("by_gatewayAccountId", ["gatewayAccountId"]),
  // What can happen in one service, as the account's catalog says. Read again once a day (docs/specs/connectors.md#which-events).
  gatewayEvents: defineTable({
    gatewayAccountId: v.id("gatewayAccounts"), service: v.string(), syncedAt: v.number(), events: v.array(catalogEvent),
    // Whether the service's tools were read too. If not, both are read again soon.
    isWhole: v.optional(v.boolean()),
  }).index("by_gatewayAccountId_and_service", ["gatewayAccountId", "service"]),
  // The values that one setting of a connection's events can have, such as its teams, so a name on a card comes from the service.
  connectorEventChoices: defineTable({
    connectionId: v.id("connectorConnections"), setting: v.string(), options: v.array(namedResource),
  }).index("by_connectionId_and_setting", ["connectionId", "setting"]),
  // One event of a connection with its settings, which Composio delivers once for all the automations that start on it (docs/specs/connectors.md#turning-an-event-on-and-off).
  connectorEventSources: defineTable({
    // The connection's own service and route, to turn it off after the connection is gone.
    projectId: v.id("projects"), connectionId: v.id("connectorConnections"), provider: v.string(), route: connectionRoute,
    // `eventOperation`: the event with its settings.
    operation: v.string(), version: v.string(),
    // Whether an automation starts on it now.
    wanted: v.boolean(),
    // Composio's ID for it, while it delivers. `asked`: Convoy asked for it, and doesn't know the answer. `renew`: while it's wanted, Convoy has to ask again.
    triggerId: v.optional(v.string()), asked: v.optional(v.literal(true)), renew: v.optional(v.literal(true)),
    // The one call to Composio about it that runs now, given up after `until`. `again`: something was decided meanwhile.
    call: v.optional(v.object({ until: v.number(), again: v.optional(v.literal(true)) })),
    // Why it couldn't be turned on, or off.
    error: v.optional(v.string()),
    // Off, with nothing left to do at Composio. It stays for its counts.
    idle: v.boolean(),
    // When Convoy last tried to bring it in step, so what can't be turned off doesn't keep the others waiting.
    triedAt: v.optional(v.number()),
  })
    .index("by_projectId_and_wanted_and_idle_and_triedAt", ["projectId", "wanted", "idle", "triedAt"])
    .index("by_route_gatewayAccountId_and_idle_and_projectId", ["route.gatewayAccountId", "idle", "projectId"])
    .index("by_connectionId_and_operation", ["connectionId", "operation"])
    .index("by_triggerId", ["triggerId"]),
  // One delivery. Deleted after a week (docs/specs/connectors.md#receiving-an-event).
  connectorEvents: defineTable({
    sourceId: v.id("connectorEventSources"), messageId: v.string(),
    // What the event happens to only once, when the service can report that twice.
    itemId: v.optional(v.string()),
    // The service's own data, as JSON.
    data: v.string(),
  })
    .index("by_sourceId_and_messageId", ["sourceId", "messageId"])
    .index("by_sourceId_and_itemId", ["sourceId", "itemId"]),
  // How many arrived in a month (UTC), in a few rows that share it, so two deliveries at once rarely write the same one.
  connectorEventCounts: defineTable({
    connectionId: v.id("connectorConnections"), sourceId: v.id("connectorEventSources"), month: v.string(), shard: v.number(), count: v.number(),
  })
    .index("by_sourceId_and_month_and_shard", ["sourceId", "month", "shard"])
    .index("by_connectionId_and_month", ["connectionId", "month"]),
  // One change an agent asked for, bound to everything it was shown with. Deleted after a day (docs/specs/connectors.md#approvals).
  connectorApprovals: defineTable({
    projectId: v.id("projects"), userId: v.id("users"), connectionId: v.id("connectorConnections"),
    // The thread whose agent asked. Absent for a call from outside one.
    threadId: v.optional(v.id("cliThreads")),
    resourceId: v.string(), operation: v.string(), version: v.string(), route: connectionRoute,
    // The connection's service, for its logo. Requests from before this field don't have it.
    provider: v.optional(v.string()),
    // The exact input as JSON, and a hash of it with everything it is bound to on the connection.
    input: v.string(), digest: v.string(),
    identity: v.optional(namedResource),
    // As shown: the tool, and names of the connection, its service, the gateway account, the granted resource and the project.
    tool: approvalTool,
    names: v.object({ connection: v.string(), service: v.string(), gateway: v.string(), resource: v.string(), project: v.string() }),
    status: approvalStatus, outcome: v.optional(callOutcome),
    // The revision of the change's history that the person approved it with (`getHistory`).
    acknowledged: v.optional(v.string()),
    // When it got its status. Absent while it's pending.
    changedAt: v.optional(v.number()),
    // Set once the decision reached the thread.
    told: v.optional(v.literal(true)),
    // Until when it can be decided, then until when it can run.
    expiresAt: v.number(),
  })
    .index("by_threadId_and_userId_and_status", ["threadId", "userId", "status"])
    .index("by_connectionId_and_digest", ["connectionId", "digest"])
    .index("by_projectId_and_userId_and_status", ["projectId", "userId", "status"]),
  // One tool that a person allowed in one thread. Every row counts: whatever ends it deletes it (docs/specs/connectors.md#allow-in-this-thread).
  connectorThreadGrants: defineTable({
    threadId: v.id("cliThreads"), userId: v.id("users"), connectionId: v.id("connectorConnections"),
    operation: v.string(), name: v.string(),
    // What it was allowed for. With any other, it is over.
    version: v.string(), route: connectionRoute, identity: v.optional(namedResource),
  })
    .index("by_threadId_and_userId_and_connectionId_and_operation", ["threadId", "userId", "connectionId", "operation"])
    .index("by_connectionId", ["connectionId"]),
  // One tool that the threads an automation starts use without asking. Every row counts, as above (docs/specs/connectors.md#allow-for-an-automation).
  connectorAutomationTools: defineTable({
    automationId: v.id("automations"), ...chosenTool.fields, by: v.id("users"),
    // What it was allowed for. With any other, it is over.
    route: connectionRoute, identity: v.optional(namedResource),
  })
    .index("by_automationId_and_connectionId_and_operation", ["automationId", "connectionId", "operation"])
    .index("by_connectionId", ["connectionId"]),
  // A tool that an agent asked for. It allows nothing: an admin's click turns it into a row above (docs/specs/connectors.md#when-an-agent-asks).
  connectorAutomationRequests: defineTable({
    automationId: v.id("automations"), projectId: v.id("projects"), ...chosenTool.fields, by: v.id("users"),
    // Asked for while creating the automation, not in an update.
    created: v.optional(v.boolean()),
    // The thread that shows the card. Absent for a call from outside one.
    threadId: v.optional(v.id("cliThreads")),
    route: connectionRoute, identity: v.optional(namedResource),
  })
    .index("by_automationId", ["automationId"])
    .index("by_connectionId", ["connectionId"])
    .index("by_projectId", ["projectId"])
    .index("by_threadId", ["threadId"]),
  connectorAudit: defineTable({
    projectId: v.id("projects"), connectionId: v.id("connectorConnections"),
    userId: v.id("users"), operation: v.string(), resourceId: v.optional(v.string()),
    outcome: v.optional(v.union(v.literal("success"), v.literal("denied"), v.literal("credential"), v.literal("unknown"), v.literal("provider"), v.literal("uncertain"))),
    added: v.optional(v.array(v.string())), removed: v.optional(v.array(v.string())),
    attribution: v.optional(attributionValidator),
    // What a change ran on: one approval, the project's setting, an automation's list, or what the person allowed in the thread. `by` gave it.
    permission: v.optional(v.object({ kind: v.union(v.literal("once"), v.literal("always"), v.literal("automation"), v.literal("thread")), by: v.id("users") })),
    // Whose list it was, or whose list changed.
    automationId: v.optional(v.id("automations")),
  }).index("by_project", ["projectId"]),
  // Users (synced from Clerk)
  users: defineTable({
    // Clerk only. Convex Auth users are matched by id (docs/specs/auth-adapters.md).
    tokenIdentifier: v.optional(v.string()),
    email: v.string(),
    name: v.string(),
    avatarUrl: v.optional(v.string()),
    // When a mailbox check proved `email`: a verified sign-up or Google. Only these rows link to Google.
    emailVerifiedAt: v.optional(v.number()),
    // The starter project while its first-run setup is open (docs/specs/onboarding.md).
    setupProjectId: v.optional(v.id("projects")),
    // The setup's linked thread; cleared with setupProjectId (docs/specs/onboarding.md#first-thread).
    setupThreadId: v.optional(v.id("cliThreads")),
    // The project's service account: no login, no membership (docs/specs/automations.md#run-as-project).
    serviceProjectId: v.optional(v.id("projects")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_email", ["email"])
    .index("by_serviceProjectId", ["serviceProjectId"]),

  // Convex Auth sign-up code while email verification is off. Written and deleted inside
  // one sign-up transaction; see docs/specs/auth-adapters.md#email-verification.
  pendingSignUpCodes: defineTable({
    email: v.string(),
    code: v.string(),
  }).index("by_email", ["email"]),

  // Organizations
  organizations: defineTable({
    name: v.string(),
    slug: v.string(),
    avatarUrl: v.optional(v.string()),
    color: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_slug", ["slug"]),

  // Organization Agent templates
  agents: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    normalizedName: v.string(),
    description: v.optional(v.string()),
    prompt: v.optional(v.string()),
    category: v.optional(v.string()),
    appearance: v.object({
      color: v.string(),
    }),
    // Bumped on every template save (OS-1759). Absent on rows written before it existed = 1.
    version: v.optional(v.number()),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_organization_and_isDeleted_and_normalizedName", ["organizationId", "isDeleted", "normalizedName"]),

  // Organization members
  organizationMembers: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    role: orgRoleValidator,
    joinedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_organization_and_user", ["organizationId", "userId"])
    .index("by_organization_and_role", ["organizationId", "role"]),

  // Slash Commands
  slashCommands: defineTable({
    scope: v.union(v.literal("organization"), v.literal("project")),
    organizationId: v.id("organizations"),
    projectId: v.optional(v.id("projects")),
    userId: v.optional(v.id("users")),
    // Migration-only legacy field. Runtime code uses `key` as the prompt label.
    title: v.optional(v.string()),
    key: v.string(),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    content: v.string(),
    autoExpand: v.boolean(),
    // OS-1215 rollout: optional until the false-default backfill is verified.
    autoSubmit: v.optional(v.boolean()),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_scope_and_organizationId_and_isDeleted_and_key", ["scope", "organizationId", "isDeleted", "key"])
    .index("by_scope_and_projectId_and_isDeleted_and_key", ["scope", "projectId", "isDeleted", "key"]),

  // Skills — multi-file instruction bundles, org- or project-scoped (docs/specs/skills.md)
  skills: defineTable({
    scope: skillScopeValidator,
    organizationId: v.id("organizations"),
    projectId: v.optional(v.id("projects")),
    name: v.string(),
    normalizedName: v.string(),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    // Bumped on every save, including a file write. Written at insert.
    version: v.number(),
    // Set on a project copy: which Skill it came from, at which version, and
    // whether it diverged since.
    sourceSkillId: v.optional(v.id("skills")),
    installedVersion: v.optional(v.number()),
    locallyEdited: v.optional(v.boolean()),
    source: v.optional(skillSourceValidator),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_scope_and_organizationId_and_isDeleted_and_normalizedName", [
      "scope",
      "organizationId",
      "isDeleted",
      "normalizedName",
    ])
    // Trailing normalizedName keeps category pages name-ordered like the
    // unfiltered list; it is missing from the names only because of Convex's
    // 64-character index-name cap.
    .index("by_scope_and_organizationId_and_isDeleted_and_category", [
      "scope",
      "organizationId",
      "isDeleted",
      "category",
      "normalizedName",
    ])
    .index("by_scope_and_projectId_and_isDeleted_and_normalizedName", ["scope", "projectId", "isDeleted", "normalizedName"])
    .index("by_scope_and_projectId_and_isDeleted_and_category", [
      "scope",
      "projectId",
      "isDeleted",
      "category",
      "normalizedName",
    ]),

  // One file inside a Skill. Addressed by `path`, never by `_id` — a whole-set
  // replace on refresh reinserts every row.
  skillFiles: defineTable({
    skillId: v.id("skills"),
    path: v.string(),
    content: v.string(),
  })
    .index("by_skillId_and_path", ["skillId", "path"]),

  // Organization Invitations
  organizationInvitations: defineTable({
    organizationId: v.id("organizations"),
    email: v.string(),
    role: invitationRoleValidator,
    token: v.string(),
    expiresAt: v.number(),
    invitedBy: v.id("users"),
    createdAt: v.number(),
    status: invitationStatusValidator,
  })
    .index("by_token", ["token"])
    .index("by_org_and_status_and_email", ["organizationId", "status", "email"]),

  // Projects
  projects: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    alias: v.string(), // Short identifier like "ABC" for Jira-style refs
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    disabledStatuses: v.optional(v.array(statusValidator)),
    hiddenTaskTableColumns: v.optional(v.array(taskTableColumnValidator)),
    // Default view for project entry links; absent means List (Table).
    defaultViewMode: v.optional(projectViewModeValidator),
    defaultBoardGroupBy: v.optional(boardGroupByValidator),
    defaultListGroupBy: v.optional(listGroupByValidator),
    defaultBoardRowGroupBy: v.optional(boardRowGroupByValidator),
    // Whether task rows show the resource count indicator (OS-882).
    // Absent means shown; counts are always maintained regardless.
    showArtifactsCount: v.optional(v.boolean()),
    // Whether Pull request check results go to the Git host (OS-2406). Absent means on.
    publishPullRequestChecks: v.optional(v.boolean()),
    // Whether the Issues page and sidebar link are on (docs/specs/github-issues.md#turning-issues-on). Absent means off.
    showIssues: v.optional(v.boolean()),
    // Default task list: where tasks created without a List go. Optional since the OS-842 widen.
    defaultListId: v.optional(defaultListValidator),
    // Default view list: what the project opens on. Absent reads as `defaultListId` (docs/specs/task-lists.md#default-lists).
    defaultViewListId: v.optional(defaultListValidator),
    // Sidebar pins for system (virtual) Lists like Backlog, which have no
    // `taskLists` row to carry pin state. Persisted Lists pin via their own
    // row (`taskLists.isPinned`); persisted pins follow `taskLists.rank`.
    pinnedSystemLists: v.optional(v.array(pinnedSystemTaskListValidator)),
    // When a member last opened it in the web app, at most once a day (docs/specs/recurring-tasks.md#inactive-project).
    lastOpenedAt: v.optional(v.number()),
    // Runs per hour for each Automation; absent means 100 (docs/specs/automations.md#the-run-limit).
    automations: v.optional(v.object({ runsPerHour: v.number() })),
    // The team environment project runs use, picked on the first Run as Project save (docs/specs/automations.md#run-as-project).
    serviceEnvironmentId: v.optional(v.id("environments")),
    // When the current setup of its Space was asked for: a queued run from before it is skipped, never replayed.
    serviceSpaceRequestedAt: v.optional(v.number()),
    // Archive closed tasks after this many days; absent means never (docs/specs/task-auto-archive.md).
    autoArchiveDays: v.optional(v.number()),
    isArchived: v.boolean(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_organization_and_isDeleted_and_isArchived", ["organizationId", "isDeleted", "isArchived"])
    .index("by_organization_and_alias_and_isDeleted", ["organizationId", "alias", "isDeleted"])
    .index("by_isDeleted_and_isArchived_and_autoArchiveDays", ["isDeleted", "isArchived", "autoArchiveDays"]),

  // Project members
  projectMembers: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    role: projectRoleValidator,
    addedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_project_and_user", ["projectId", "userId"]),

  // Project-local Agents
  projectAgents: defineTable({
    projectId: v.id("projects"),
    sourceAgentId: v.optional(v.id("agents")),
    name: v.string(),
    normalizedName: v.string(),
    description: v.optional(v.string()),
    prompt: v.optional(v.string()),
    category: v.optional(v.string()),
    appearance: v.object({
      color: v.string(),
    }),
    // Assignment automation config (OS-1094). Stores composer prompt content +
    // preferred cliType/mode, never a user-specific CLI profile/path.
    automation: v.optional(projectAgentAutomationValidator),
    // Source-template version this copy carries, and whether it was edited
    // locally since (OS-1759). Both absent = installed at version 1, clean.
    installedVersion: v.optional(v.number()),
    locallyEdited: v.optional(v.boolean()),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_project_and_isDeleted_and_normalizedName", ["projectId", "isDeleted", "normalizedName"]),

  // Agent files (docs/specs/agent-files.md#storage). Own table so agent lists never load them.
  // Exactly one of agentId (a template) and projectAgentId (a copy) is set.
  agentFiles: defineTable({
    agentId: v.optional(v.id("agents")),
    projectAgentId: v.optional(v.id("projectAgents")),
    path: v.string(),
    content: v.string(),
    updatedAt: v.number(),
    updatedBy: v.id("users"),
    updatedAttribution: v.optional(attributionValidator),
  })
    .index("by_agentId_and_path", ["agentId", "path"])
    .index("by_projectAgentId_and_path", ["projectAgentId", "path"]),

  // Workflow definitions (docs/specs/workflow-data-schema.md). Holds the one
  // freely editable draft; runs pin immutable workflowVersions rows.
  workflows: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    color: v.optional(v.string()),
    draftDefinition: workflowDefinitionValidator,
    // Set true on insert and on every definition save; cleared only by the
    // version cut at run start (OS-1366). The flag is the change detector.
    dirtySinceLastVersion: v.boolean(),
    latestVersionId: v.optional(v.id("workflowVersions")),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_project_and_isDeleted_and_updatedAt", ["projectId", "isDeleted", "updatedAt"]),

  // Immutable definition copies cut at run start (ADR 0006): never edited or
  // deleted, so run history stays readable after Workflow soft deletion.
  workflowVersions: defineTable({
    workflowId: v.id("workflows"),
    projectId: v.id("projects"),
    versionNumber: v.number(),
    definition: workflowDefinitionValidator,
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_workflow_and_versionNumber", ["workflowId", "versionNumber"]),

  // One Workflow execution (docs/specs/workflow-data-schema.md → Run tree).
  // Mutable Lane and Step state is normalized into the two tables below
  // because Lanes run concurrently.
  workflowRuns: defineTable({
    workflowId: v.id("workflows"),
    workflowVersionId: v.id("workflowVersions"),
    projectId: v.id("projects"),
    startedBy: v.id("users"),
    attachedTaskId: v.optional(v.id("tasks")),
    // Stamped on the container and every lane thread (OS-2383).
    attachedPullRequest: v.optional(attachedPullRequestValidator),
    selection: runSelectionValidator,
    status: workflowRunStatusValidator,
    startedAt: v.number(),
    lastActivityAt: v.number(),
    completedAt: v.optional(v.number()),
    canceledAt: v.optional(v.number()),
  })
    .index("by_project_and_status_and_lastActivityAt", ["projectId", "status", "lastActivityAt"])
    // Run history is starter-scoped (threads are user-scoped), so the index is too.
    .index("by_workflow_and_startedBy_and_startedAt", ["workflowId", "startedBy", "startedAt"]),

  workflowRunLanes: defineTable({
    runId: v.id("workflowRuns"),
    laneId: v.string(),
    laneType: v.union(v.literal("single"), v.literal("parallel")),
    laneOrder: v.number(),
    // A single Lane's thread, created lazily for its first executable Step.
    threadId: v.optional(v.id("cliThreads")),
    hold: v.optional(laneHoldValidator),
    // Set while the engine holds this lane's thread parked as `waiting_input`
    // on a wait step — the cli domain writes the same status for its own
    // reasons, so the park is stored, never inferred (OS-1871).
    waitParkedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  }).index("by_run_and_laneId", ["runId", "laneId"]),

  // Per-Step orchestration state. Carries no copy of the definition — readers
  // resolve prompt/script/overrides from the pinned version via
  // `definitionStepId`; `promptOverride` (the start dialog's first-prompt
  // edit) is the one run-local exception.
  workflowRunSteps: defineTable({
    runId: v.id("workflowRuns"),
    stageId: v.string(),
    laneId: v.string(),
    definitionStepId: v.string(),
    stageOrder: v.number(),
    laneOrder: v.number(),
    stepOrder: v.number(),
    promptOverride: v.optional(composerContentValidator),
    resolvedExecution: v.optional(resolvedExecutionValidator),
    status: workflowRunStepStatusValidator,
    threadId: v.optional(v.id("cliThreads")),
    userMessageId: v.optional(v.id("cliMessages")),
    assistantMessageId: v.optional(v.id("cliMessages")),
    // The starting user approved this Bash step's script (docs/specs/workflows.md
    // → Bash steps); unset while an approval-mode step waits.
    approvedAt: v.optional(v.number()),
    attemptCount: v.number(),
    errorMessage: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
  })
    .index("by_run_and_stageOrder_and_laneOrder_and_stepOrder", ["runId", "stageOrder", "laneOrder", "stepOrder"]),

  // Project task Lists
  taskLists: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    normalizedName: v.string(),
    ref: v.string(),
    color: v.optional(v.string()),
    searchText: v.string(),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.id("users")),
    // LexoRank-compatible project-wide List order. Optional during the
    // backfill window for legacy rows.
    rank: v.optional(v.string()),
    // Sidebar pin (OS-978). Pinned Lists render for every project member.
    // Persisted pinned Lists follow List rank; system pins keep their own
    // project-embedded chronological order.
    isPinned: v.optional(v.boolean()),
    pinnedAt: v.optional(v.number()),
    pinnedBy: v.optional(v.id("users")),
    // Per-List default view override (OS-1566). Absent means "inherit the
    // project default" — distinct from an explicit "list", which stops
    // inheriting a project-level Board default. `defaultBoardGroupBy` is only
    // meaningful when `defaultViewMode` is "board".
    defaultViewMode: v.optional(projectViewModeValidator),
    defaultBoardGroupBy: v.optional(boardGroupByValidator),
    defaultListGroupBy: v.optional(listGroupByValidator),
    defaultBoardRowGroupBy: v.optional(boardRowGroupByValidator),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_and_normalizedName", ["projectId", "normalizedName"])
    .index("by_project_and_ref", ["projectId", "ref"])
    .index("by_project_and_isArchived_and_rank", ["projectId", "isArchived", "rank"])
    .index("by_project_and_isPinned_and_rank", ["projectId", "isPinned", "rank"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["projectId", "isArchived"],
    }),

  // Project labels (OS-1004): single-valued task classification driving the
  // label board grouping. Hard-deleted via taskLabels.remove, which resolves
  // all referencing tasks in the same mutation.
  projectLabels: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    normalizedName: v.string(), // trimmed + lowercased, for per-project uniqueness
    color: v.string(), // same palette as taskLists color
    rank: v.string(), // LexoRank; label order = board column order
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_and_rank", ["projectId", "rank"])
    .index("by_project_and_normalizedName", ["projectId", "normalizedName"]),

  // Project check catalog (docs/specs/task-checks.md). `key` never changes:
  // checklists and check results reference Checks by key.
  checkDefinitions: defineTable({
    projectId: v.id("projects"),
    key: v.string(),
    label: v.string(),
    instruction: v.string(),
    showInPullRequestList: v.optional(v.boolean()), // a status icon on PR list rows (OS-2400)
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_projectId_and_key", ["projectId", "key"]),

  // Named, ordered sets of catalog Check keys. A task type key appears in at
  // most one checklist per project: that checklist is the type's default.
  checklists: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    normalizedName: v.string(), // trimmed + lowercased, for per-project uniqueness
    checkKeys: v.array(v.string()),
    taskTypeKeys: v.array(v.string()),
    pullRequests: v.optional(v.boolean()), // the project's Pull request checklist; at most one (OS-2400)
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_projectId_and_normalizedName", ["projectId", "normalizedName"]),

  // One setup script per project and repo (docs/specs/cli-worktrees.md#worktree-setup-scripts).
  // Clearing the script deletes the row.
  projectWorktreeSetups: defineTable({
    projectId: v.id("projects"),
    repoKey: v.string(), // "packtrain/convoy": owner/repo of the remote, lowercased, host ignored
    script: v.string(), // bash, length-capped in the save mutation
    revision: v.number(), // +1 every time `script` changes
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_projectId_and_repoKey", ["projectId", "repoKey"]),

  // "This user approved this revision." One row per user and setup, overwritten on re-approval.
  projectWorktreeSetupApprovals: defineTable({
    userId: v.id("users"),
    setupId: v.id("projectWorktreeSetups"),
    revision: v.number(),
    approvedAt: v.number(),
  }).index("by_userId_and_setupId", ["userId", "setupId"]),

  // One answer to one Check from one run (docs/specs/task-checks.md). The newest
  // result per `checkKey` is current; older ones are history. Never edited.
  checkResults: defineTable({
    projectId: v.id("projects"),
    taskId: v.optional(v.id("tasks")), // unset: owned by a thread with no task (OS-2293), or by `pullRequest`
    // Set: owned by this PR's head revision, never by a task or thread (OS-2400). `ref` is the Attached pull request's.
    pullRequest: v.optional(v.object({ ref: v.string(), headSha: v.string() })),
    threadId: v.id("cliThreads"),
    messageId: v.id("cliMessages"),
    checkKey: v.string(),
    label: v.string(), // snapshot; the catalog label wins while the key exists
    status: checkResultStatusValidator,
    note: v.optional(v.string()),
    value: v.optional(v.string()), // the answer, e.g. "High" or "+3" (OS-2385)
    files: v.array(cliMessageAttachmentValidator),
    artifactId: v.optional(v.id("artifacts")), // any task in the project; never updated
    artifactName: v.optional(v.string()), // snapshot at report time
    threadTitle: v.string(), // snapshot at report time
    threadOwnerId: v.id("users"),
    reportedAt: v.number(),
    githubPublishError: v.optional(v.string()), // a PR result GitHub has no check run for, and why (OS-2401)
  })
    .index("by_taskId_and_reportedAt", ["taskId", "reportedAt"])
    .index("by_threadId_and_taskId_and_pullRequestRef_and_reportedAt", ["threadId", "taskId", "pullRequest.ref", "reportedAt"])
    .index("by_projectId_and_pullRequestRef_and_reportedAt", ["projectId", "pullRequest.ref", "reportedAt"])
    .index("by_projectId_and_pullRequestRef_and_checkKey_and_reportedAt", ["projectId", "pullRequest.ref", "checkKey", "reportedAt"]),

  // One row per blob a check result shows, so `lib/storageRepo` keeps it.
  checkResultFiles: defineTable({
    resultId: v.id("checkResults"),
    storageId: v.id("_storage"),
  })
    .index("by_resultId", ["resultId"])
    .index("by_storageId", ["storageId"]),

  // List-scoped task sections (OS-2137). Hard-deleted via tasks.sections.remove,
  // which clears sectionId on every referencing task in the same mutation.
  taskSections: defineTable({
    projectId: v.id("projects"),
    listKey: v.string(), // same key as tasks.listKey, so Backlog can have sections
    name: v.string(),
    color: v.optional(v.string()),
    rank: v.string(),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project_and_listKey_and_rank", ["projectId", "listKey", "rank"]),

  // Tasks
  tasks: defineTable({
    projectId: v.id("projects"),
    parentId: v.optional(v.id("tasks")), // Reference to parent task (undefined = top-level)
    taskTypeKey: v.optional(v.string()), // Key from BUILT_IN_TASK_TYPES (defaults to "task")
    clientId: v.string(), // Client-generated stable ID for React keys
    refNumber: v.number(), // Numeric part of ref ID (e.g., 5 for "ABC-5")
    name: v.string(),
    description: v.optional(v.string()),
    searchText: v.optional(v.string()),
    priority: priorityValidator,
    dueDate: v.optional(v.number()),
    status: statusValidator,
    listKey: v.optional(v.string()), // Canonical List membership key, e.g. "list:<taskListId>" or "system:backlog"
    // Split assignment model (OS-1335): assigneeId is the human owner,
    // delegatedToAgentId the agent executing the task.
    assigneeId: v.optional(v.id("users")),
    delegatedToAgentId: v.optional(v.id("projectAgents")),
    tags: v.array(v.string()),
    // Single project label (OS-1004). taskLabels.remove clears/reassigns this
    // on every referencing task (incl. deleted/archived) in the same mutation.
    labelId: v.optional(v.id("projectLabels")),
    // Root tasks only; subtasks follow their root (OS-2137).
    sectionId: v.optional(v.id("taskSections")),
    // Unset follows the task type's default checklist; null means no checks.
    // A deleted checklist reads as unset (docs/specs/task-checks.md).
    checklistId: v.optional(v.union(v.id("checklists"), v.null())),
    externalLinks: v.optional(v.array(taskExternalLinkValidator)),
    // Denormalized counts of taskAttachments/artifacts rows (OS-882),
    // maintained by the attachment/artifact mutations. Absent on legacy rows;
    // readers treat them as 0.
    attachmentCount: v.optional(v.number()),
    artifactCount: v.optional(v.number()),
    // The image attachment on its board card (docs/specs/task-covers.md).
    // `storageId` is copied so a board read needs no attachment row.
    cover: v.optional(v.object({ attachmentId: v.id("taskAttachments"), storageId: v.id("_storage") })),
    rank: v.string(),
    createdBy: v.id("users"),
    // Set when an agent created it for `createdBy` (docs/specs/agent-attribution.md).
    createdAttribution: v.optional(attributionValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
    scheduledDeletionId: v.optional(v.id("_scheduled_functions")),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.id("users")),
    // When the task entered its current closed status (docs/specs/task-closed-at.md).
    closedAt: v.optional(v.number()),
    // When its auto-archive wait began: `closedAt`, or a later restore (docs/specs/task-auto-archive.md#the-timer).
    autoArchiveFrom: v.optional(v.number()),
    // Copy of its taskRecurrences row on a Recurring task (docs/specs/recurring-tasks.md).
    recurrence: v.optional(taskRecurrenceSummaryValidator),
    // On an Occurrence: its Recurring task and slot (docs/specs/recurring-tasks.md#what-an-occurrence-carries).
    occurrenceOf: v.optional(occurrenceOfValidator),
    // The connection's item an automation made it for, so there is no second one (docs/specs/automations.md#one-task-for-each-item).
    madeFrom: v.optional(madeFromValidator),
  })
    .index("by_project_and_isDeleted_and_isArchived_and_createdAt", ["projectId", "isDeleted", "isArchived", "createdAt"])
    .index("by_project_and_isDeleted_and_isArchived_and_archivedAt", ["projectId", "isDeleted", "isArchived", "archivedAt"])
    .index("by_parent_and_isDeleted_and_rank", ["parentId", "isDeleted", "rank"])
    .index("by_project_and_isDeleted_and_isArchived_and_parentId_and_rank", ["projectId", "isDeleted", "isArchived", "parentId", "rank"])
    .index("by_project_and_isDeleted_and_isArchived_and_listKey_and_rank", ["projectId", "isDeleted", "isArchived", "listKey", "rank"])
    .index("by_project_deleted_archived_listKey_status_rank", ["projectId", "isDeleted", "isArchived", "listKey", "status", "rank"])
    .index("by_project_deleted_archived_status_archivedAt", ["projectId", "isDeleted", "isArchived", "status", "archivedAt"])
    .index("by_project_and_isDeleted_and_isArchived_and_refNumber", ["projectId", "isDeleted", "isArchived", "refNumber"])
    // No isDeleted/isArchived here: label delete resolution must reach ALL
    // referencing tasks, including soft-deleted and archived ones.
    .index("by_project_and_labelId", ["projectId", "labelId"])
    .index("by_project_and_isDeleted_and_status_and_closedAt", ["projectId", "isDeleted", "status", "closedAt"])
    .index("by_project_deleted_archived_parent_autoArchiveFrom", ["projectId", "isDeleted", "isArchived", "parentId", "autoArchiveFrom"])
    .index("by_sectionId_and_rank", ["sectionId", "rank"])
    .index("by_madeFrom_automationId_and_madeFrom_item", ["madeFrom.automationId", "madeFrom.item"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["projectId", "isDeleted", "isArchived", "status", "assigneeId", "delegatedToAgentId", "listKey"],
    }),

  // One row per Recurring task (docs/specs/recurring-tasks.md).
  taskRecurrences: defineTable({
    ...recurrencePrecheckFields,
    projectId: v.id("projects"),
    taskId: v.id("tasks"),
    rule: recurrenceRuleValidator,
    timezone: v.string(), // IANA zone
    paused: v.boolean(),
    // Set when a slot paused it in an inactive project; cleared on Resume.
    pauseReason: v.optional(v.literal("inactive")),
    // The last `set`; slot writes do not move it. Unset means `_creationTime`.
    savedAt: v.optional(v.number()),
    // The user it creates Occurrences and starts threads as.
    actingUserId: v.id("users"),
    // The interval counts from here; reset when the rule or timezone changes.
    firstSlotAt: v.number(),
    // Set only while the task is open and the Recurrence is not paused.
    nextFireAt: v.optional(v.number()),
    skippedSinceSpawn: v.number(),
    lastRun: v.optional(recurrenceLastRunValidator),
    // Open Occurrences plus the 10 newest closed ones, oldest first; the last is the latest.
    occurrenceIds: v.array(v.id("tasks")),
    // "Create in": the List new Occurrences go to the top of. Unset means under the task.
    targetListKey: v.optional(v.string()),
    // "Start a thread for every occurrence"; the stored composer is kept while it is off.
    startThread: v.optional(v.boolean()),
    thread: v.optional(recurrenceThreadValidator),
    // Prefix each Occurrence's name with its slot time; unset means on.
    datePrefix: v.optional(v.boolean()),
    // Start each Occurrence's thread as a background thread; unset means off. A Workflow run ignores it.
    backgroundThread: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_taskId", ["taskId"])
    .index("by_nextFireAt", ["nextFireAt"])
    .index("by_projectId", ["projectId"]),

  // Per-project task ref counter (OS-934). Isolated from the `projects` document so
  // creating a task patches this narrowly-subscribed row instead of the project doc, which
  // is in the read set of nearly every workspace query. `nextRefNumber` is the next ref to
  // hand out; bulk flows reserve a range by advancing it once (OS-935).
  taskRefCounters: defineTable({
    projectId: v.id("projects"),
    nextRefNumber: v.number(),
  }).index("by_project", ["projectId"]),

  // A file stored for a project, e.g. an image in a Markdown artifact (docs/specs/project-files.md).
  // Its row keeps the blob alive; nothing deletes one yet.
  projectFiles: defineTable({
    projectId: v.id("projects"),
    storageId: v.id("_storage"),
    fileName: v.string(),
    contentType: v.string(),
    size: v.number(),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_storageId", ["storageId"]),

  // Artifacts (docs/specs/project-artifacts.md#data-model). The body lives in artifactContents.
  artifacts: defineTable({
    projectId: v.id("projects"),
    taskId: v.optional(v.id("tasks")), // absent = a project artifact
    folderId: v.optional(v.id("artifactFolders")), // absent = the project's root, or a task artifact
    // Project artifacts always store it; task artifacts leave it absent, which means team.
    visibility: v.optional(v.union(v.literal("private"), v.literal("team"))),
    name: v.string(),
    fileName: v.string(),
    contentType: v.union(v.literal("markdown"), v.literal("html")),
    // Plain text, at most 500 characters; derived for Markdown, writer-supplied otherwise.
    preview: v.optional(v.string()),
    // The lowercased name, so the Name sort ignores case. Every project artifact has it.
    nameSortKey: v.optional(v.string()),
    source: v.union(v.literal("user"), v.literal("agent")),
    runId: v.optional(v.string()),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    // Recorded, not shown (docs/specs/agent-attribution.md).
    createdAttribution: v.optional(attributionValidator),
    updatedAttribution: v.optional(attributionValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_task_and_updatedAt", ["taskId", "updatedAt"])
    // The project list, one per sort key (docs/specs/project-artifacts.md#artifacts).
    .index("by_project_and_visibility_and_updatedAt", ["projectId", "visibility", "updatedAt"])
    .index("by_project_and_visibility_and_createdAt", ["projectId", "visibility", "createdAt"])
    .index("by_project_and_visibility_and_nameSortKey", ["projectId", "visibility", "nameSortKey"])
    // An owner's artifacts of one visibility: Private, Shared by you, and the owner halves of the merged lists.
    .index("by_project_and_createdBy_and_visibility_and_updatedAt", ["projectId", "createdBy", "visibility", "updatedAt"])
    .index("by_project_and_createdBy_and_visibility_and_createdAt", ["projectId", "createdBy", "visibility", "createdAt"])
    .index("by_project_and_createdBy_and_visibility_and_nameSortKey", ["projectId", "createdBy", "visibility", "nameSortKey"])
    // The same lists for one folder, or the root (docs/specs/project-artifacts.md#folders).
    .index("by_project_folder_visibility_updatedAt", ["projectId", "folderId", "visibility", "updatedAt"])
    .index("by_project_folder_visibility_createdAt", ["projectId", "folderId", "visibility", "createdAt"])
    .index("by_project_folder_visibility_nameSortKey", ["projectId", "folderId", "visibility", "nameSortKey"])
    .index("by_project_folder_createdBy_visibility_updatedAt", ["projectId", "folderId", "createdBy", "visibility", "updatedAt"])
    .index("by_project_folder_createdBy_visibility_createdAt", ["projectId", "folderId", "createdBy", "visibility", "createdAt"])
    .index("by_project_folder_createdBy_visibility_nameSortKey", ["projectId", "folderId", "createdBy", "visibility", "nameSortKey"])
    .searchIndex("search_name", { searchField: "name", filterFields: ["projectId", "visibility", "createdBy", "contentType"] }),

  // A folder of project artifacts and other folders (docs/specs/project-artifacts.md#artifactfolders-new-os-3495).
  artifactFolders: defineTable({
    projectId: v.id("projects"),
    parentId: v.optional(v.id("artifactFolders")), // absent = the root
    // The owner is `createdBy`. A subfolder has its parent's visibility, and a private one its owner too.
    visibility: v.union(v.literal("private"), v.literal("team")),
    name: v.string(),
    nameSortKey: v.string(),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_parent_visibility_nameSortKey", ["projectId", "parentId", "visibility", "nameSortKey"])
    // A member's own private folders.
    .index("by_project_parent_createdBy_visibility_nameSortKey", ["projectId", "parentId", "createdBy", "visibility", "nameSortKey"]),

  // A team-wide sidebar pin of a project Team artifact (docs/specs/project-artifacts.md#pins).
  // Its own table, with the name copied, so edits to a pinned artifact don't rerun the sidebar.
  artifactPins: defineTable({
    projectId: v.id("projects"),
    artifactId: v.id("artifacts"),
    name: v.string(),
    contentType: v.union(v.literal("markdown"), v.literal("html")),
    pinnedAt: v.number(),
    pinnedBy: v.id("users"),
  })
    .index("by_project_and_pinnedAt", ["projectId", "pinnedAt"])
    .index("by_artifact", ["artifactId"]),

  // One row per artifact, so list reads don't load bodies.
  artifactContents: defineTable({
    artifactId: v.id("artifacts"),
    content: v.string(),
  }).index("by_artifact", ["artifactId"]),

  // A saved state of an artifact's content (docs/specs/project-artifacts.md#versions). The newest is the current
  // content and has no body; a later version closes it by storing one in artifactVersionContents.
  artifactVersions: defineTable({
    artifactId: v.id("artifacts"),
    name: v.string(),
    createdBy: v.id("users"),
    attribution: v.optional(attributionValidator),
    reason: v.union(v.literal("edit"), v.literal("agent"), v.literal("restore")),
    createdAt: v.number(),
  }).index("by_artifact_and_createdAt", ["artifactId", "createdAt"]),

  // A closed version's body, apart so the version rail reads no content.
  artifactVersionContents: defineTable({
    versionId: v.id("artifactVersions"),
    content: v.string(),
  }).index("by_version", ["versionId"]),

  // Task Attachments
  // One row per task-linked thread (OS-1094, OS-2579); see lib/contracts/agentThreadWork.ts.
  agentThreadWork: defineTable({
    projectId: v.id("projects"),
    taskId: v.id("tasks"),
    ...agentThreadWorkEntryValidator.fields,
  })
    .index("by_thread", ["threadId"])
    .index("by_project_and_task", ["projectId", "taskId"]),

  taskAttachments: defineTable({
    taskId: v.id("tasks"),
    storageId: v.id("_storage"),
    fileName: v.string(),
    fileSize: v.number(), // bytes
    contentType: v.string(), // MIME type
    uploadedBy: v.id("users"),
    // Recorded, not shown (docs/specs/agent-attribution.md).
    attribution: v.optional(attributionValidator),
    uploadedAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_storageId", ["storageId"]),

  // Transient internal event bus (OS-1123). NOT history — that's taskActivityLogs.
  // Rows are janitor-deleted after EVENT_TTL_MS. Ingest reads `key` to drop a repeat (docs/specs/internal-event-bus.md#event-keys).
  events: defineTable(appEventValidator).index("by_key", ["key"]),

  // One row per Automation (docs/specs/automations.md#tables-and-fields).
  automations: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    paused: v.boolean(),
    pauseReason: v.optional(v.literal("run_limit")),
    // The member who last saved its Trigger or Actions; its threads run as them.
    actingUserId: v.id("users"),
    runAs: automationRunAsValidator,
    trigger: automationTriggerValidator,
    actions: v.array(automationActionValidator),
    revision: v.optional(v.number()),
    // Counts the changes to what it does, unlike `revision`, which also counts a new name. Its threads keep the number they started from.
    ruleNumber: v.optional(v.number()),
    // Set while it has tools that run without asking: from which rule on, and which changes an admin has to confirm first (docs/specs/connectors.md#when-the-automation-changes).
    tools: v.optional(v.object({ from: v.number(), paused: v.optional(v.array(automationChange.extend({ by: v.id("users") }))) })),
    precheckTargets: v.optional(v.array(v.object({ id: v.string(), path: v.string(), repository: v.optional(v.string()) }))),
    // How many `automationRuns` rows are kept, so the oldest goes past the cap.
    runCount: v.optional(v.number()),
    // The run limit's current hour (docs/specs/automations.md#the-run-limit).
    runWindow: v.optional(automationRunWindowValidator),
    // For the settings list's last result and warning.
    lastRun: v.optional(automationLastRunValidator),
  })
    // An event reads by all three; the settings list by project.
    .index("by_projectId_and_triggerKind_and_paused", ["projectId", "trigger.kind", "paused"]),

  // One row per run of an Automation, skipped ones included; the newest 100 are kept.
  automationRuns: defineTable({
    automationId: v.id("automations"),
    eventId: v.optional(v.id("events")),
    precheck: v.optional(automationPrecheckValidator),
    exitCode: v.optional(v.number()),
    projectId: v.id("projects"),
    about: automationRunAboutValidator,
    // "acme/web#482 Fix the login redirect", so the row reads after the pull request is gone.
    aboutLabel: v.string(),
    outcome: automationRunOutcomeValidator,
    reason: v.optional(automationSkipReasonValidator),
    missing: v.optional(automationMissingValidator),
    error: v.optional(v.string()), // a `failed` skip's error
    threadId: v.optional(v.id("cliThreads")),
    // The task Create a task made, or the one already tracking the issue, with its ref as of the run.
    taskId: v.optional(v.id("tasks")),
    taskRef: v.optional(v.string()),
    // Who it ran as, so the runs list links a thread only for its owner without reading the thread.
    actingUserId: v.optional(v.id("users")),
    // A `queued` run's event, run again when the project's Space registers (docs/specs/automations.md#run-as-project).
    queued: v.optional(automationQueuedEventValidator),
  })
    .index("by_automationId", ["automationId"])
    .index("by_automationId_and_eventId", ["automationId", "eventId"])
    .index("by_automationId_and_outcome", ["automationId", "outcome"])
    .index("by_projectId_and_outcome", ["projectId", "outcome"]),

  // What one project-run Automation's runs may do (docs/specs/automations.md#run-as-project). Written with the Automation.
  projectGrants: defineTable({
    projectId: v.id("projects"),
    automationId: v.id("automations"),
    integration: projectGrantIntegrationValidator,
    resource: projectGrantResourceValidator,
    action: projectGrantActionValidator,
  }).index("by_automationId", ["automationId"]),

  // Per-recipient notifications (OS-1354) — the hub every delivery channel consumes.
  // Written by the bus fan-out handler; `snapshot` is frozen render data so the inbox needs
  // no joins. Cron-deleted after NOTIFICATION_RETENTION_MS.
  //
  // ponytail: `organizationId` is optional for legacy rows only — every write path requires
  // it and the backfill has run everywhere. Narrowing it would validate every row in *every*
  // deployment on deploy, breaking stale dev/preview ones that never ran the backfill.
  notifications: defineTable({
    userId: v.id("users"),
    type: notificationTypeValidator,
    actorUserId: v.optional(v.id("users")),
    // Set when the actor's agent did it (docs/specs/agent-attribution.md#notifications).
    attribution: v.optional(attributionValidator),
    organizationId: v.optional(v.id("organizations")),
    projectId: v.id("projects"),
    subject: eventSubjectValidator,
    read: v.boolean(),
    readAt: v.optional(v.number()),
    snapshot: notificationSnapshotValidator,
    // When the source write happened: coalescing never replaces a newer one (OS-3089).
    sourceCreatedAt: v.optional(v.number()),
  })
    .index("by_user_and_org", ["userId", "organizationId"])
    .index("by_user_and_org_and_read", ["userId", "organizationId", "read"])
    .index("by_user_and_org_and_project", ["userId", "organizationId", "projectId"])
    .index("by_user_and_org_and_project_and_read", ["userId", "organizationId", "projectId", "read"])
    .index("by_user_and_type_and_subjectId_and_read", ["userId", "type", "subject.id", "read"]),

  // Sparse per-user notification preference overrides (OS-1354): only rows
  // that differ from the code-level defaults exist. `projectId` is reserved
  // for per-project overrides — v1 only reads rows with it unset.
  notificationPreferences: defineTable({
    userId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    type: notificationTypeValidator,
    channel: notificationChannelValidator,
    enabled: v.boolean(),
  }).index("by_user", ["userId"]),

  // Task Activity Logs
  taskActivityLogs: defineTable({
    taskId: v.id("tasks"),
    userId: v.id("users"), // Who performed the action
    // Set when an agent did it for `userId` (docs/specs/agent-attribution.md).
    attribution: v.optional(attributionValidator),
    eventType: eventTypeValidator,
    changeDetails: v.optional(changeDetailsValidator),
    createdAt: v.number(),
  })
    .index("by_task_and_createdAt", ["taskId", "createdAt"]),

  // Task Comments
  taskComments: defineTable({
    taskId: v.id("tasks"),
    authorId: v.id("users"),
    // Set when an agent wrote it for `authorId` (docs/specs/agent-attribution.md).
    attribution: v.optional(attributionValidator),
    content: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    isEdited: v.boolean(),
  }).index("by_task_and_createdAt", ["taskId", "createdAt"]),

  // Task Comment Attachments
  taskCommentAttachments: defineTable({
    commentId: v.id("taskComments"),
    storageId: v.id("_storage"),
    fileName: v.string(),
    fileSize: v.number(),
    contentType: v.string(),
    uploadedBy: v.id("users"),
    uploadedAt: v.number(),
  })
    .index("by_comment", ["commentId"])
    .index("by_storageId", ["storageId"]),

  // Uploads a user finished but has not yet attached to a task or comment (OS-1901).
  // The row is the proof of ownership; it is spent when the blob is attached.
  taskAttachmentPendingUploads: defineTable({
    userId: v.id("users"),
    storageId: v.id("_storage"),
    createdAt: v.number(),
  }).index("by_storageId", ["storageId"]),

  // Artifact Comments — range-anchored comments on markdown artifact content.
  // Anchors live here, never inside the artifact markdown (ADR 0005); see
  // docs/specs/artifact-comments.md.
  artifactComments: defineTable({
    artifactId: v.id("artifacts"),
    projectId: v.optional(v.id("projects")), // backfilled by migrations:backfillArtifactCommentProjects
    taskId: v.optional(v.id("tasks")), // the task artifact's task; absent on project artifacts
    parentId: v.optional(v.id("artifactComments")), // absent = root; present = reply to a root (flat)
    authorId: v.id("users"),
    // Set when an agent wrote it for `authorId` (docs/specs/agent-attribution.md).
    attribution: v.optional(attributionValidator),
    content: v.string(),
    // Comment anchor (roots only): the selected snippet plus surrounding
    // context, copied at creation. Offsets are search hints, not authoritative.
    anchor: v.optional(
      v.object({
        text: v.string(),
        prefix: v.string(),
        suffix: v.string(),
        startOffset: v.number(),
        endOffset: v.number(),
      })
    ),
    status: v.optional(v.union(v.literal("open"), v.literal("resolved"))), // roots only
    createdAt: v.number(),
    updatedAt: v.number(),
    isEdited: v.boolean(),
  })
    .index("by_artifact_and_createdAt", ["artifactId", "createdAt"])
    .index("by_parent_and_createdAt", ["parentId", "createdAt"]),

  // API Keys for MCP Server access
  apiKeys: defineTable({
    userId: v.optional(v.id("users")), // User who owns this key; none for a team environment's key
    name: v.string(), // Display name (e.g., "Claude Code")
    keyHash: v.string(), // SHA-256 hash of the full key
    keyPrefix: v.string(), // First 16 chars for display (sk_user_abc...)
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()), // max 1 year from creation; undefined = never (manual keys only)
    scope: apiKeyStoredScopeValidator,
    // Auto-mint provenance/audience; undefined = manual key (see validators.ts).
    kind: v.optional(apiKeyKindValidator),
    sourceKeyId: v.optional(v.id("apiKeys")),
  })
    .index("by_keyHash", ["keyHash"]) // For validation lookups
    .index("by_user", ["userId"]) // For listing all keys
    .index("by_userId_and_kind_and_name", ["userId", "kind", "name"]) // CLI re-login replacement
    .index("by_kind_and_expiresAt", ["kind", "expiresAt"]) // Expiry sweep
    .index("by_sourceKeyId", ["sourceKeyId"]), // Worker cleanup on source deletion

  // Enrolled environments: a machine as its own principal. A user environment belongs to one person
  // (docs/specs/cli-user-environments.md); a team one to an organization (docs/specs/cli-team-environments.md).
  environments: defineTable(
    v.union(
      v.object({
        scope: v.literal("user"),
        userId: v.id("users"),
        apiKeyId: v.id("apiKeys"),
        availability: v.literal("all"),
        // Convoy Desktop runs here with a service that picks project folders itself (docs/specs/cli-user-environments.md#managed-setup).
        managedSetup: v.optional(v.boolean()),
        preferredAgent: v.optional(cliTypeValidator),
        desktopLocation: v.optional(v.string()),
        ...environmentFields,
      }),
      v.object({
        scope: v.literal("team"),
        organizationId: v.id("organizations"),
        // Projects allowed to use it; empty allows every project of the organization (OS-2690).
        projectIds: v.array(v.id("projects")),
        // Allowed projects a project admin connected; members see it there (OS-2685).
        connectedProjectIds: v.optional(v.array(v.id("projects"))),
        // The admin who added it: display only, never an execution identity.
        createdBy: v.id("users"),
        // Absent until the machine enrolls with its token.
        apiKeyId: v.optional(v.id("apiKeys")),
        // Runtimes the machine has a team default key for (`convoy keys use --team`); absent until it reports (OS-2690).
        teamKeyRuntimes: v.optional(v.array(cliTypeValidator)),
        ...environmentFields,
      })
    )
  )
    .index("by_apiKeyId", ["apiKeyId"])
    .index("by_userId_and_isDeleted", ["userId", "isDeleted"])
    .index("by_organizationId_and_isDeleted", ["organizationId", "isDeleted"]),

  // The service's 30 s environment heartbeat, one row per online environment. No subscription
  // reads it, as with `cliSessionHeartbeats` (OS-2549).
  environmentHeartbeats: defineTable({
    environmentId: v.id("environments"),
    lastHeartbeatAt: v.number(),
    // The last sample and its time, read once when a popover opens (docs/specs/cli-environment-load.md).
    load: v.optional(environmentLoadValidator),
    loadSampledAt: v.optional(v.number()),
  })
    .index("by_environmentId", ["environmentId"])
    .index("by_lastHeartbeatAt", ["lastHeartbeatAt"]),

  // A project's first-use setup on an environment, only while pending or failed; the registered
  // profile is the result (docs/specs/cli-user-environments.md#first-use-in-a-project).
  setupRequests: defineTable({
    environmentId: v.id("environments"),
    userId: v.id("users"),
    projectId: v.id("projects"),
    profileKey: v.string(),
    folder: v.optional(v.string()), // absent in isolated mode: the key names the folder
    source: setupSourceValidator,
    // Set when a user environment's source is "clone"; a team request's "clone" has none: the project's linked repositories (OS-2687).
    cloneUrl: v.optional(v.string()),
    // Team environment: the worker key minted for this request; cancel and failure revoke it (OS-2685).
    workerKeyId: v.optional(v.id("apiKeys")),
    // `project`: the project's service account's Space (docs/specs/cli-team-environments.md#the-projects-service-account).
    executionKind: v.optional(v.literal("project")),
    status: setupRequestStatusValidator,
    error: v.optional(v.string()),
  })
    .index("by_environmentId_and_status", ["environmentId", "status"])
    // A team environment has one request per member and project.
    .index("by_environmentId_and_projectId_and_userId", ["environmentId", "projectId", "userId"])
    .index("by_userId_and_projectId", ["userId", "projectId"]),

  // CLI Profiles (persistent connection identity - one per user per project per profileKey)
  cliProfiles: defineTable({
    userId: v.id("users"),
    projectId: v.id("projects"),
    profileKey: v.optional(v.string()), // TOML profile key (e.g. "os-local")
    name: v.string(), // Connection name (defaults to hostname)
    hostname: v.optional(v.string()), // Machine hostname
    paths: v.array(
      v.object({
        id: v.string(), // crypto.randomUUID(), stable reference for threads
        path: v.string(), // Absolute filesystem path
        label: v.string(), // Display name (defaults to basename)
        gitRemoteUrl: v.optional(v.string()),
        // Absent = configured path; "worktree" = synced from `git worktree list`;
        // "repo" = a git repo detected inside a configured path (cli-multi-repo-projects.md).
        kind: v.optional(cliProfilePathKindValidator),
        parentPathId: v.optional(v.string()), // id of the path this worktree or repo belongs to
        branch: v.optional(v.string()), // checked-out branch
        lastCommit: v.optional(cliWorktreeLastCommitValidator), // worktree HEAD at the last scan
      })
    ),
    createdAt: v.number(),
    lastConnectedAt: v.optional(v.number()), // Updated on each connection
    // Last advertised CLI runtimes (from the most recent registration), so
    // composers can offer runtime/model options while the CLI is offline.
    // A live session's availableClis always wins over this snapshot.
    lastKnownClis: v.optional(v.array(availableCliValidator)),
    // A project Space: when it first reported its repositories, so a missing clone stops waiting (docs/specs/automations.md#run-as-project).
    reposReportedAt: v.optional(v.number()),
    // Usage limits runs hit on this connection's keys; a reconnect clears them (OS-2974).
    keyUsageLimits: v.optional(v.array(cliKeyUsageLimitValidator)),
    // Set when the profile registered on an environment key (cli-user-environments.md).
    environmentId: v.optional(v.id("environments")),
    // Its worker follows the workspace's one folder, so another path is that folder moved (cli-user-environments.md#a-moved-folder).
    oneFolder: v.optional(v.boolean()),
    // The Desktop service instance that starts this profile's worker when work arrives, and its CLI version
    // (docs/specs/cli-user-environments.md#on-demand-projects).
    onDemand: v.optional(v.object({ instanceId: v.string(), appVersion: v.string() })),
    // Worktrees cleanup left in place because their changes are too large to save; shown to admins as a count and size.
    oversizedWorktrees: v.optional(v.array(oversizedWorktreeValidator)),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    deletedBy: v.optional(v.id("users")),
  })
    .index("by_environmentId_and_isDeleted", ["environmentId", "isDeleted"])
    // A removed Space's key stays taken on its machine, which keeps the registration (OS-2690).
    .index("by_environment_profileKey_isDeleted_project_and_user", ["environmentId", "profileKey", "isDeleted", "projectId", "userId"])
    .index("by_user_project_profileKey_and_isDeleted", ["userId", "projectId", "profileKey", "isDeleted"])
    .index("by_user_project_and_isDeleted_and_createdAt", ["userId", "projectId", "isDeleted", "createdAt"])
    .index("by_user_and_isDeleted_and_createdAt", ["userId", "isDeleted", "createdAt"]),

  // CLI Sessions (ephemeral - active when CLI is running)
  cliSessions: defineTable({
    memoryPressure: v.optional(memoryPressureValidator),
    profileId: v.id("cliProfiles"), // References the persistent profile
    instanceId: v.string(), // UUID generated by CLI - uniquely identifies each CLI process
    apiKeyId: v.id("apiKeys"),
    // Denormalized for efficient listing by project / ownership checks.
    // Optional to keep backward compatibility with any existing sessions.
    userId: v.optional(v.id("users")),
    projectId: v.optional(v.id("projects")),
    availableClis: v.array(availableCliValidator),
    // @useconvoy/cli package version reported at register. Absent on sessions
    // from older CLIs.
    appVersion: v.optional(v.string()),
    // Whether this CLI connection streams partial (delta) events for runs it
    // serves. Chosen at `convoy connect` time (on by default since OS-1659;
    // `--buffered` opts out).
    supportsPartialStreaming: v.optional(v.boolean()),
    // Whether this CLI connection answers interactive approval requests
    // (tool approvals, questions, plan approvals).
    supportsInteractiveApprovals: v.optional(v.boolean()),
    // Whether this CLI connection can inject steer-requested user messages
    // into an in-progress run (OS-1111).
    supportsSteering: v.optional(v.boolean()),
    // Per-runtime steering capability (CLI >= 0.8.0): the cliType slugs this
    // connection can steer (codex only over the app-server transport). Absent
    // on older sessions, where `supportsSteering` meant Claude Code only.
    steeringCliTypes: v.optional(v.array(v.string())),
    // Set when the session registered on an environment key.
    environmentId: v.optional(v.id("environments")),
    startedAt: v.number(),
    // Changes only on connect, disconnect and the offline sweep, never on a heartbeat (OS-2549).
    isOnline: v.boolean(),
    // Stamped by the offline sweep; the sweep deletes the session VISIBLE_THRESHOLD_MS later.
    offlineAt: v.optional(v.number()),
  })
    .index("by_environmentId", ["environmentId"])
    .index("by_profile_and_isOnline", ["profileId", "isOnline"])
    .index("by_user_and_isOnline", ["userId", "isOnline"])
    .index("by_isOnline_and_offlineAt", ["isOnline", "offlineAt"])
    .index("by_instanceId", ["instanceId"]),

  // The 30 s CLI heartbeat, one row per online session (OS-2549). Only liveness code reads it,
  // so a heartbeat re-runs no subscription. Spec: docs/architecture/cli-bridge.md#online-status.
  cliSessionHeartbeats: defineTable({
    sessionId: v.id("cliSessions"),
    lastHeartbeatAt: v.number(),
  })
    .index("by_sessionId", ["sessionId"])
    .index("by_lastHeartbeatAt", ["lastHeartbeatAt"]),

  // A claimed thread's lease, renewed every 30 s (OS-2550). Only claim gates read it, so a
  // renewal re-runs no thread query. Deleted on release. Spec: docs/architecture/cli-bridge.md#claim-lease.
  cliThreadClaimLeases: defineTable({
    threadId: v.id("cliThreads"),
    expiresAt: v.number(),
  }).index("by_threadId", ["threadId"]),

  // Last cumulative Codex usage snapshot, diffed per append batch to de-cumulate token
  // counts (OS-1527). Only `appendRunContent` reads it (OS-2550); see docs/specs/cost-tracking.md.
  cliThreadCodexUsageCursors: defineTable({
    threadId: v.id("cliThreads"),
    cursor: codexUsageCursorValidator,
  }).index("by_threadId", ["threadId"]),

  // A thread's access and binding fields, which run lifecycle writes never change (OS-2615).
  // Per-thread queries read this row instead of the hot `cliThreads` row. Mirrored by
  // cliThreadsRepo. Spec: docs/architecture/cli-bridge.md#thread-access-row.
  cliThreadAccess: defineTable({
    threadId: v.id("cliThreads"),
    userId: v.id("users"),
    projectId: v.id("projects"),
    profileId: v.id("cliProfiles"),
    pathId: v.string(),
    cliType: cliTypeValidator,
    isDeleted: v.boolean(),
    sharedAt: v.optional(v.number()),
    kind: v.optional(cliThreadKindValidator),
    parentThreadId: v.optional(v.id("cliThreads")),
    inlineForkOf: v.optional(v.id("cliThreads")),
    workflowRunId: v.optional(v.id("workflowRuns")),
    associatedTaskId: v.optional(v.id("tasks")),
    attachedPullRequest: v.optional(attachedPullRequestValidator),
    pullRequestChecks: v.optional(pullRequestChecksRunValidator),
    checklistId: v.optional(v.id("checklists")),
  }).index("by_threadId", ["threadId"]),

  // Thread state folded from the chunk stream: plan, context window, usage limits, background
  // tasks, goal, proposed plan, stop confirmation (OS-2624). Folds write this row, so they re-run
  // no thread list. Spec: docs/architecture/cli-bridge.md#thread-stream-metadata-row.
  cliThreadStreamMetadata: defineTable({
    threadId: v.id("cliThreads"),
    ...cliThreadStreamMetadataValidator.fields,
  }).index("by_threadId", ["threadId"]),

  // A thread's Agent files at creation, never changed (docs/specs/agent-files.md#snapshot). Own table so thread lists never load it.
  cliThreadAgentFiles: defineTable({
    threadId: v.id("cliThreads"),
    ...threadAgentFilesValidator.fields,
  })
    .index("by_threadId", ["threadId"]),

  // CLI Chats (conversations with CLIs)
  cliThreads: defineTable({
    userId: v.id("users"),
    projectId: v.id("projects"),
    profileId: v.id("cliProfiles"),
    pathId: v.string(), // References a path entry's `id` in cliProfiles.paths
    path: v.string(), // Snapshot of the path string at chat creation (fallback display)
    cliType: cliTypeValidator,
    title: v.string(),
    status: cliThreadStatusValidator,
    processingState: cliThreadProcessingStateValidator,
    // Container threads (OS-1364, docs/specs/thread-groups.md): `kind` marks a
    // transcript-less container; children point at it via `parentThreadId` and drop out of
    // the flat list. One nesting level — a child is never a container. `aggregateStatus`,
    // `childCount` and the unread/attention aggregates are denorms kept at the repo write seam.
    kind: v.optional(cliThreadKindValidator),
    parentThreadId: v.optional(v.id("cliThreads")),
    // Workflow run binding (OS-1366): `workflowRunId` marks the run's container
    // (kind "group") and every run-created Lane thread; `workflowLaneId` names
    // the Lane a thread executes; `workflowRunStepId` is set on Parallel-Lane
    // threads only (one thread per Step). Set at creation, never changed.
    workflowRunId: v.optional(v.id("workflowRuns")),
    workflowLaneId: v.optional(v.string()),
    workflowRunStepId: v.optional(v.id("workflowRunSteps")),
    aggregateStatus: v.optional(cliThreadAggregateStatusValidator),
    childCount: v.optional(v.number()),
    // Child-derived Watch Tower bucket, independent of workflow run status.
    childWatchStatus: v.optional(cliThreadWatchStatusValidator),
    hasUnreadChildren: v.optional(v.boolean()),
    hasAttentionChildren: v.optional(v.boolean()),
    // Oldest live child's execution branch (OS-1476) — the group row's branch
    // chip. Same seam-maintained denorm family as the fields above.
    originBranch: v.optional(v.string()),
    // Oldest live child's attached task (OS-1557) — the group row's task ref
    // chip. Denorm only: a container is never a task's `agentThreadWork`
    // participant, so this must not be read as an association.
    originTaskId: v.optional(v.id("tasks")),
    // Which child the two `origin*` denorms above were read from (OS-1599).
    // Lets the write seam answer "can this child's patch move `originBranch`/
    // `originTaskId`?" from the container doc alone, instead of collecting the
    // children to find the oldest. Not a display field.
    originThreadId: v.optional(v.id("cliThreads")),
    // The thread whose agent spawned this one through MCP `create_thread` (OS-1162).
    // Deliberately independent of `parentThreadId`, which cannot express a spawn tree:
    // grandchildren flatten into one container, and spawning from a plain thread creates a
    // fresh one. Set once at creation. No index yet — OS-1299 adds one for its per-spawner cap.
    //
    // Write paths check it names a live thread of the same user, which is what keeps that cap
    // honest (the index has no `userId`). Not a resolvability guarantee: the spawner can be
    // soft-deleted later, so readers must tolerate a dangling pointer.
    spawnedByThreadId: v.optional(v.id("cliThreads")),
    // The thread whose run created this one, from its signed context, not from a named source. Only it may subscribe
    // later (docs/specs/thread-subscriptions.md#subscribing-later). Absent for a person's create.
    createdByThreadId: v.optional(v.id("cliThreads")),
    // Threads told about this one's status changes (docs/specs/thread-subscriptions.md). Set by its creator.
    subscribers: v.optional(v.array(threadSubscriberValidator)),
    // Parent run this thread was branched from (OS-1397). Set once at creation;
    // `threadId` may dangle after the parent is deleted. Spec: cli-thread-fork.md.
    forkedFrom: v.optional(cliThreadForkedFromValidator),
    // Auto-derived values (OS-1450): never written directly by a caller.
    // `cliThreadsRepo.patchThreadWithStatusProjection` recomputes the whole
    // object from the merged doc at every write that can touch a derivation
    // input.
    statusProjection: v.optional(
      v.object({
        // Watch Tower bucket (OS-1259). Inputs: status, readAt,
        // attentionAcknowledgedAt, doneAt, lastActivityAt,
        // hasPendingInteraction, queueHeldAt.
        watchTowerStatus: cliThreadWatchStatusValidator,
        // Indexed form of `isThreadDone`, for the thread list's Done section
        // (OS-1451).
        isDone: v.boolean(),
      })
    ),
    // Denormalized "a run is parked on a pending interaction request"
    // (approval/question). Maintained by cli/interactionRequests write paths;
    // makes a mid-stream AskUserQuestion surface as waiting_input.
    hasPendingInteraction: v.optional(v.boolean()),
    hasPendingUserMessages: v.boolean(),
    // Held queue (OS-1374): set by Stop when unprocessed user messages remain
    // (and by edit-last when it un-stamps the run's other messages). Held threads keep
    // `hasPendingUserMessages: true` but are excluded from CLI pickup until
    // the next send / retry clears the hold (or the queue empties by delete).
    queueHeldAt: v.optional(v.number()),
    claimedBySessionId: v.optional(v.id("cliSessions")),
    activeAssistantMessageId: v.optional(v.id("cliMessages")),
    associatedTaskId: v.optional(v.id("tasks")),
    // The first PR sent or attached; never replaced (docs/specs/github-integration.md → Pull requests in threads).
    attachedPullRequest: v.optional(attachedPullRequestValidator),
    // The first Issue sent or attached; never replaced (docs/specs/github-issues.md#attached-issues).
    attachedIssue: v.optional(attachedIssueValidator),
    // The first artifact a message carried; never replaced (docs/specs/project-artifacts.md#artifact-sidebar).
    attachedArtifactId: v.optional(v.id("artifacts")),
    // A Pull request checks run (OS-2400): its results belong to `attachedPullRequest` at this head, set at creation.
    pullRequestChecks: v.optional(pullRequestChecksRunValidator),
    // Marks a Guide run (OS-2412), set at creation; its `integrationPullRequestGuides` row is found by thread. The head is the one requested.
    pullRequestGuide: v.optional(v.object({ headSha: v.string() })),
    // A thread Convoy starts for a feature, kept out of the thread list (OS-2513). Set at creation, never changed. Spec: cli-thread-list.md.
    // "inlineFork" keeps an Inline fork out of both lists (docs/specs/cli-thread-fork.md#inline-forks).
    isBackground: v.optional(v.union(v.literal(true), v.literal("inlineFork"))),
    // An Inline fork's parent: the thread whose reply it shows under. Set at creation (docs/specs/cli-thread-fork.md#inline-forks).
    inlineForkOf: v.optional(v.id("cliThreads")),
    // The Automation that started the thread (docs/specs/automations.md#the-thread). Set at creation.
    automationId: v.optional(v.id("automations")),
    // The `ruleNumber` it started from. Set at creation; absent on threads from before OS-3400.
    automationRule: v.optional(v.number()),
    // The Automations behind the thread and how often each ran on the way to it, at most 20; set at creation (docs/specs/automations.md#the-round-limit).
    automationRounds: v.optional(automationRoundsValidator),
    // The Recurrence that started the thread (docs/specs/recurring-tasks.md#starting-the-thread). Set at creation.
    recurrenceId: v.optional(v.id("taskRecurrences")),
    // A task-less thread's own Checklist (OS-2293); unset means no Checks, since a thread has no type.
    checklistId: v.optional(v.id("checklists")),
    // Immutable Project agent binding (OS-1138): set only at thread creation,
    // never changed or cleared afterwards. `agentPromptSnapshot` copies the
    // agent's prompt at creation; later agent edits never affect the thread.
    projectAgentId: v.optional(v.id("projectAgents")),
    agentPromptSnapshot: v.optional(v.string()),
    streamWatchdogId: v.optional(v.id("_scheduled_functions")),
    // The thread's git state (OS-1450). Patched as a whole through
    // `cliThreadsRepo`, which merges into the stored object.
    git: v.optional(
      v.object({
        // Pending/resolved worktree creation spec. While `status` is
        // "pending", `pathId` points at the parent repo path; the CLI creates
        // the worktree on claim and repoints `pathId` via
        // `cli/worktrees.resolveCreated`.
        worktree: v.optional(cliThreadWorktreeValidator),
        previousWorkingDirectory: v.optional(v.string()),
        // `previousWorkingDirectory` came from `cli/worktrees.moveThread` (OS-2622).
        movedByAgent: v.optional(v.literal(true)),
        legacyCheckpointsUnsafe: v.optional(v.boolean()),
        // Branch actually checked out when the CLI last started executing this
        // thread (OS-1247). Overwritten on every run start; absent for
        // detached HEAD, non-Git paths, and threads that never ran.
        executionBranch: v.optional(v.string()),
        // Last-known PR snapshot for the thread's branch (OS-1370). Written by
        // `cli/threads.reportPullRequest` after each successful CLI-side forge
        // lookup at run completion; a successful lookup that finds no PR clears
        // it, while failed lookups never reach the server (last-known survives).
        pullRequest: v.optional(cliThreadPullRequestValidator),
        // Multi-repo folder (docs/specs/cli-multi-repo-projects.md#branch-and-pull-requests): each repo's
        // branch, only while they differ (else `executionBranch` holds the shared one), and each repo's PR.
        repoBranches: v.optional(v.array(cliThreadRepoBranchValidator)),
        repoPullRequests: v.optional(v.array(cliThreadRepoPullRequestValidator)),
        // Cumulative diff-stat totals across the thread's completed runs
        // (OS-1252), incremented by the complete path from each run's
        // diffSummary. Unset when no run carried a summary.
        linesAdded: v.optional(v.number()),
        linesRemoved: v.optional(v.number()),
      })
    ),
    // Denormalized thread-level state derived from the chunk stream (OS-1442) or the message
    // stream (OS-1454). Lives here because both lists are paginated: anything computed by
    // scanning what the client loaded is wrong once the source scrolls out of the window.
    // Holds the last-used CLI selection. The stream fields moved to `cliThreadStreamMetadata`
    // (OS-2624) and are legacy here until `moveThreadStreamMetadata` has run.
    metadata: v.optional(cliThreadMetadataValidator),
    readAt: v.optional(v.number()), // When user last read this chat (null = unread)
    attentionAcknowledgedAt: v.optional(v.number()),
    // Explicit "mark as done" (OS-1382). Also the done-tab sort key.
    doneAt: v.optional(v.number()),
    // Sticky done mark (OS-2176): only an explicit not-done or a user turn
    // clears it. Unset on legacy marks, which still expire on newer activity.
    isMarkedDone: v.optional(v.boolean()),
    // The watched pull request's checks still run (docs/specs/pull-request-watch.md#watch-status-slice-4).
    // Written only when it flips; a Watch Tower bucket input.
    pullRequestChecksRunning: v.optional(v.literal(true)),
    // The thread watches its pull request; on a group, one of its threads does. For the eye in thread lists.
    pullRequestWatched: v.optional(v.literal(true)),
    createdAt: v.number(),
    lastActivityAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.optional(v.number()),
    // Pin-to-top in the thread list (OS-1173).
    isPinned: v.optional(v.boolean()),
    pinnedAt: v.optional(v.number()),
    // Read-only sharing with project teammates (OS-1574). Presence is the
    // flag — set on share, cleared on unshare — so a later shared-threads
    // list can order by "most recently shared".
    sharedAt: v.optional(v.number()),
  })
    // `inline` in an index name is `inlineForkOf`: the lists match only rows with it unset (docs/specs/cli-thread-fork.md#inline-forks).
    .index("by_userId_projectId_isDeleted_kind_inline_lastActivityAt", ["userId", "projectId", "isDeleted", "kind", "inlineForkOf", "lastActivityAt"])
    // Flat thread list (OS-1364): the sort × done index family all
    // discriminate on `parentThreadId` so container children (field set) drop
    // out; `eq(..., undefined)` matches legacy rows with the field unset.
    // `isBackground` splits off the Background threads view (OS-2513); `eq(..., undefined)` is the normal list.
    .index("by_user_project_deleted_parent_background_lastActivity", ["userId", "projectId", "isDeleted", "parentThreadId", "isBackground", "lastActivityAt"])
    .index("by_parentThreadId", ["parentThreadId"])
    .index("by_inlineForkOf_deleted_reply", ["inlineForkOf", "isDeleted", "forkedFrom.reply.messageId"])
    .index("by_workflowRunId", ["workflowRunId"])
    // Top-level Watch Tower sections. Spec: watch-tower.md.
    .index("by_user_project_deleted_parent_watchTowerStatus_lastActivity", [
      "userId", "projectId", "isDeleted", "parentThreadId", "statusProjection.watchTowerStatus", "lastActivityAt",
    ])
    .index("by_project_deleted_parent_watchTowerStatus_lastActivity", [
      "projectId", "isDeleted", "parentThreadId", "statusProjection.watchTowerStatus", "lastActivityAt",
    ])
    .index("by_user_deleted_parent_watchTowerStatus_lastActivity", [
      "userId",
      "isDeleted",
      "parentThreadId",
      "statusProjection.watchTowerStatus",
      "lastActivityAt",
    ])
    // Desktop attention feed and pre-backfill Watch Tower keep individual children.
    .index("by_user_deleted_kind_watchTowerStatus_lastActivity", [
      "userId",
      "isDeleted",
      "kind",
      "statusProjection.watchTowerStatus",
      "lastActivityAt",
    ])
    // Desktop popover (OS-1237): active threads across all projects.
    .index("by_user_processing_deleted_inline_lastActivity", ["userId", "processingState", "isDeleted", "inlineForkOf", "lastActivityAt"])
    .index("by_user_pending_deleted_inline_lastActivity", ["userId", "hasPendingUserMessages", "isDeleted", "inlineForkOf", "lastActivityAt"])
    .index("by_user_project_task_deleted_inline_lastActivity", ["userId", "projectId", "associatedTaskId", "isDeleted", "inlineForkOf", "lastActivityAt"])
    .index("by_project_attachedPullRequestRef_deleted_inline_lastActivity", ["projectId", "attachedPullRequest.ref", "isDeleted", "inlineForkOf", "lastActivityAt"])
    .index("by_project_attachedIssueRef_deleted_inline_lastActivity", ["projectId", "attachedIssue.ref", "isDeleted", "inlineForkOf", "lastActivityAt"])
    .index("by_project_attachedArtifactId_deleted_inline_lastActivity", ["projectId", "attachedArtifactId", "isDeleted", "inlineForkOf", "lastActivityAt"])
    // A pull request event's thread: the newest working on its branch (docs/specs/automations.md#the-round-limit).
    .index("by_project_executionBranch_deleted", ["projectId", "git.executionBranch", "isDeleted"])
    .index("by_profile_pending_deleted_lastActivityAt", ["profileId", "hasPendingUserMessages", "isDeleted", "lastActivityAt"])
    .index("by_user_project_deleted_parent_background_createdAt", ["userId", "projectId", "isDeleted", "parentThreadId", "isBackground", "createdAt"])
    // Thread-list sections (OS-1451): the two above × the isDone filter.
    .index("by_user_project_deleted_isDone_parent_background_lastActivity", [
      "userId",
      "projectId",
      "isDeleted",
      "statusProjection.isDone",
      "parentThreadId",
      "isBackground",
      "lastActivityAt",
    ])
    .index("by_user_project_deleted_isDone_parent_background_createdAt", [
      "userId",
      "projectId",
      "isDeleted",
      "statusProjection.isDone",
      "parentThreadId",
      "isBackground",
      "createdAt",
    ])
    // Pinned section (OS-1173).
    .index("by_user_project_deleted_pinned_pinnedAt", ["userId", "projectId", "isDeleted", "isPinned", "pinnedAt"])
    // Shared-threads view (OS-1576): `listSharedByProject` reads it as
    // `.eq(userId).eq(projectId).eq(isDeleted, false).gt("sharedAt", 0)` —
    // unset `sharedAt` sorts before every number, so the range excludes
    // unshared rows — then `.order("desc")` for most recently shared first.
    .index("by_user_project_deleted_sharedAt", ["userId", "projectId", "isDeleted", "sharedAt"])
    .index("by_claimedBySessionId", ["claimedBySessionId"])
    // Worktree cleanup: the threads in one checkout (docs/specs/cli-worktrees.md#automatic-cleanup).
    .index("by_profileId_and_pathId_and_isDeleted", ["profileId", "pathId", "isDeleted"]),

  // CLI Messages (individual messages in threads)
  cliMessages: defineTable({
    threadId: v.id("cliThreads"),
    role: cliMessageRoleValidator,
    profileId: v.id("cliProfiles"),
    cliType: cliTypeValidator,
    cliMode: v.optional(v.string()),
    cliModel: v.optional(cliModelValidator),
    cliEffort: v.optional(cliEffortValidator),
    cliVersion: v.optional(v.string()),
    cliContext: v.optional(cliMessageContextValidator),
    taskId: v.optional(v.id("tasks")),
    pullRequest: v.optional(attachedPullRequestValidator),
    issue: v.optional(attachedIssueValidator),
    attachments: v.optional(v.array(cliMessageAttachmentValidator)),
    artifacts: v.optional(v.array(cliMessageArtifactValidator)),
    nextChunkOrder: v.optional(v.number()),
    content: v.array(
      v.object({
        type: v.string(), // "text", "tool_use", "tool_result", etc.
        data: v.string(), // Content or JSON stringified data
        timestamp: v.number(),
      })
    ),
    processedContent: v.optional(v.string()),
    // User message is a runtime slash command (e.g. "/compact"): delivered to
    // the agent raw as its own solo run, never expanded or envelope-wrapped.
    runtimeCommand: v.optional(v.boolean()),
    // Runs before the queue: a runtime command (OS-2339, cli-runtime-commands.md), or the message
    // resuming a failed run (OS-3288, cli-thread-cancel-processing.md).
    queueFirst: v.optional(v.boolean()),
    // Non-human sender of a user message (OS-1162), written only by MCP
    // `send_thread_message`. Absent means a human sent it from the composer,
    // which is what absence already meant, so existing rows need no backfill.
    // Not `origin*` — that prefix means something else on `cliThreads`.
    sentBy: v.optional(cliMessageSentByValidator),
    // The agent thread whose `convoy threads stop` / `stop_thread` ended this assistant run (OS-2875).
    stoppedBy: v.optional(cliMessageThreadSenderValidator),
    status: cliMessageStatusValidator,
    // Claim mechanism for preventing race conditions
    claimedBySessionId: v.optional(v.id("cliSessions")),
    claimedAt: v.optional(v.number()),
    // Set by Stop: the stopped run's session may still append its last output until `until` (OS-3224).
    stopDrain: v.optional(v.object({ sessionId: v.id("cliSessions"), until: v.number() })),
    processedAt: v.optional(v.number()),
    processedBySessionId: v.optional(v.id("cliSessions")),
    runId: v.optional(v.string()),
    // User asked to inject this queued message into the in-progress run
    // (steering). Cleared whenever the message is stamped into a run.
    steerRequestedAt: v.optional(v.number()),
    // Set when the message was consumed by steering into an active run.
    // Its content then renders inline in the assistant stream (marker chunk),
    // so the standalone bubble is hidden. Cleared on retry.
    steeredAt: v.optional(v.number()),
    // Git change summary for the run this assistant message represents
    // (OS-1142). Written by `complete`; absent for non-git working
    // directories, capture failures, and runs that changed nothing.
    diffSummary: v.optional(cliRunDiffSummaryValidator),
    // When this run's first cost event was recorded. Later usage-bearing
    // batches merge tokens without incrementing rollup `runCount`.
    costRecordedAt: v.optional(v.number()),
    codexModelState: v.optional(codexModelStateValidator),
    // The Workflow run Step this message executes (OS-1366): stamped on
    // run-dispatched user messages and their assistant replies, so the
    // orchestrator can re-point Step message links on retry.
    workflowRunStepId: v.optional(v.id("workflowRunSteps")),
    // A Bash step's script (OS-1886): the CLI runs it instead of prompting the
    // agent, as its own solo run like `runtimeCommand`. User messages only.
    scriptRequest: v.optional(cliScriptRequestValidator),
    // How that script run ended; written by `complete` on the assistant message.
    scriptResult: v.optional(cliScriptResultValidator),
    errorMessage: v.optional(v.string()), // Error details if failed
    // Why `fail` stopped the run, when the CLI could tell; fills the "Continue on" menu (OS-2837).
    failureReason: v.optional(cliRunFailureReasonValidator),
    // Redacted reason code and stderr tail behind the card's collapsed Diagnostics (OS-2840).
    errorDiagnostics: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_thread_and_createdAt", ["threadId", "createdAt"]) // For paginated listByThread
    // Run membership: un-stamping and re-delivering a stranded run both need
    // its rows without scanning thread history (OS-1672).
    .index("by_thread_and_runId_and_createdAt", ["threadId", "runId", "createdAt"])
    .index("by_thread_and_role_and_createdAt", ["threadId", "role", "createdAt"])
    .index("by_thread_and_role_and_processedAt_and_createdAt", ["threadId", "role", "processedAt", "createdAt"]),

  // A user message waiting for its send time (OS-2661). Off `cliMessages`, whose
  // queue reads treat every unprocessed user row as deliverable. Spec:
  // docs/specs/scheduled-thread-messages.md.
  cliScheduledMessages: defineTable({
    threadId: v.id("cliThreads"),
    content: v.string(),
    sendAt: v.number(),
    // The agent's thread that scheduled it, or a usage-limit continuation (OS-2662); absent means a person did.
    sentBy: v.optional(cliScheduledMessageSenderValidator),
    scheduledFunctionId: v.optional(v.id("_scheduled_functions")),
    // Set when it fired; the row stays for the usage-limit continuation cap.
    sentAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_threadId_and_sentAt_and_sendAt", ["threadId", "sentAt", "sendAt"])
    // The usage-limit continuation cap counts a thread's recent rows of one kind.
    .index("by_threadId_and_sentByKind_and_createdAt", ["threadId", "sentBy.kind", "createdAt"]),

  // Attachment references for CLI message uploads (used for pending upload cleanup)
  cliMessageAttachmentRefs: defineTable({
    threadId: v.id("cliThreads"),
    messageId: v.id("cliMessages"),
    storageId: v.id("_storage"),
    // The message's role; unset on rows written before OS-2289.
    role: v.optional(cliMessageRoleValidator),
    createdAt: v.number(),
  })
    .index("by_storageId", ["storageId"])
    // An annotated image's original must already be in the thread (OS-2773).
    .index("by_storageId_and_threadId", ["storageId", "threadId"])
    .index("by_messageId", ["messageId"])
    // Evidence tab: the thread's agent files, newest first (OS-2289).
    .index("by_threadId_and_role", ["threadId", "role"]),

  // Pending CLI message uploads (uploaded but not yet persisted on a message).
  cliMessagePendingUploads: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    storageId: v.id("_storage"),
    createdAt: v.number(),
  })
    .index("by_storageId", ["storageId"])
    // Retention sweep: drafts keep unsent uploads (OS-2141).
    .index("by_createdAt", ["createdAt"]),

  // CLI Message stream chunks (assistant content payload stored per chunk row).
  // `threadId` and `profileId` are denormalized from `cliMessages` to support
  // selective thread-scoped reads and operational debugging without parent fetches.
  cliMessageChunks: defineTable({
    messageId: v.id("cliMessages"),
    threadId: v.id("cliThreads"),
    profileId: v.id("cliProfiles"),
    chunkOrder: v.number(),
    type: v.string(),
    data: v.string(),
    normalizedEvent: v.optional(cliNormalizedEventValidator),
    // Partial-streaming rows (deltas) that are superseded by the final whole
    // message chunks; deleted when the assistant message completes.
    // `literal(true)`, not `boolean`: the flag is set or absent, never `false`
    // — which is what lets readers address the stored range as
    // `eq("ephemeral", undefined)` (OS-1673).
    ephemeral: v.optional(v.literal(true)),
    timestamp: v.number(),
    createdAt: v.number(),
  })
    .index("by_thread_and_message_and_chunkOrder", ["threadId", "messageId", "chunkOrder"])
    .index("by_thread_and_message_and_createdAt_and_chunkOrder", ["threadId", "messageId", "createdAt", "chunkOrder"])
    .index("by_thread_and_createdAt_and_messageId_and_chunkOrder", ["threadId", "createdAt", "messageId", "chunkOrder"])
    // Batched post-completion cleanup of partial-streaming rows, and the tail
    // scans that must exclude them: `ephemeral` before `chunkOrder` keeps a
    // reader's index range disjoint from that cleanup's write set (OS-1673).
    // Ephemeral rows are `true`, stored rows leave the field unset, so readers
    // address the stored range as `eq("ephemeral", undefined)`.
    .index("by_thread_and_message_and_ephemeral_and_chunkOrder", ["threadId", "messageId", "ephemeral", "chunkOrder"]),

  // The chunk cursor of an in-flight assistant message. Off `cliMessages` so a
  // 4/s flush invalidates no envelope subscription (OS-1729); no query reads
  // this table. Created on the run's first flush, and at settle its value is
  // written back to `cliMessages.nextChunkOrder` and the row deleted.
  cliMessageStreamHeads: defineTable({
    messageId: v.id("cliMessages"),
    nextChunkOrder: v.number(),
  }).index("by_message", ["messageId"]),

  // Interactive requests from a running CLI agent to the web user (tool
  // approvals, questions, plan approvals). Provider-neutral: `kind` + opaque
  // JSON payloads so future runtimes (Codex, ...) reuse the same channel.
  cliInteractionRequests: defineTable({
    threadId: v.id("cliThreads"),
    messageId: v.id("cliMessages"), // assistant target for the run
    sessionId: v.id("cliSessions"),
    profileId: v.id("cliProfiles"),
    requestId: v.string(), // CLI-generated, unique per thread
    kind: cliInteractionKindValidator, // imported from lib/contracts/validators
    payloadJson: v.string(),
    status: cliInteractionStatusValidator,
    responseJson: v.optional(v.string()),
    answeredAt: v.optional(v.number()),
    // The thread whose agent answered; absent when a person did (docs/specs/thread-subscriptions.md#answering).
    answeredByThreadId: v.optional(v.id("cliThreads")),
    // Subscribers this question was sent to, so subscribing again never repeats it.
    sentToThreadIds: v.optional(v.array(v.id("cliThreads"))),
    cancelledReason: v.optional(v.string()),
    // Tied to the thread claim lease (not the 60s session heartbeat).
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_thread_and_status_and_expiresAt", ["threadId", "status", "expiresAt"])
    .index("by_session_and_status_and_answeredAt", ["sessionId", "status", "answeredAt"])
    .index("by_thread_and_requestId", ["threadId", "requestId"]),

  cliPrechecks: defineTable({
    awaitingIssue: v.optional(v.boolean()),
    source: v.union(
      v.object({ kind: v.literal("automation"), id: v.id("automationRuns") }),
      v.object({ kind: v.literal("recurrence"), id: v.id("taskRecurrences"), requestId: v.string() }),
    ),
    profileId: v.id("cliProfiles"),
    userId: v.id("users"),
    projectId: v.id("projects"),
    pathId: v.string(),
    path: v.string(),
    script: v.string(),
    checkTimeoutSeconds: v.optional(v.number()),
    env: v.record(v.string(), v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
    sessionId: v.optional(v.id("cliSessions")),
  })
    .index("by_source", ["source"])
    .index("by_profile_and_session", ["profileId", "sessionId"]),

  // One row per runnable thread, precheck or worktree operation of an on-demand profile, written with the
  // queue change; the Desktop service wakes workers from it (docs/specs/cli-user-environments.md#on-demand-projects).
  onDemandWork: defineTable({
    environmentId: v.id("environments"),
    /** The service that published the profile: another one reads none of its rows. */
    instanceId: v.string(),
    profileId: v.id("cliProfiles"),
    projectId: v.id("projects"),
    sourceId: v.union(v.id("cliThreads"), v.id("cliPrechecks"), v.id("cliWorktreeOps")),
  })
    .index("by_environmentId_and_instanceId_and_profileId", ["environmentId", "instanceId", "profileId"])
    .index("by_profileId", ["profileId"])
    .index("by_sourceId", ["sourceId"]),

  // Filesystem git-worktree operations the web asks a connected CLI to run
  // outside any thread (rescan refs/worktrees, remove a worktree). The web
  // enqueues + watches the row; the CLI subscribes to pending ops per profile
  // and fulfills them. Rows are ephemeral (pruned via scheduler after a TTL).
  cliWorktreeOps: defineTable({
    profileId: v.id("cliProfiles"),
    requestedBy: v.id("users"),
    kind: cliWorktreeOpKindValidator,
    pathId: v.string(), // rescan: repo path entry id; remove: worktree entry id
    path: v.string(), // resolved absolute path snapshot for the CLI
    parentPath: v.optional(v.string()), // remove: parent repo path to run git from
    filePath: v.optional(v.string()), // readFile/diffFile: repo-relative file path
    filePaths: v.optional(v.array(v.string())), // revertWorkingTree: the files the user saw
    allowLegacyCheckpoint: v.optional(v.boolean()),
    preRef: v.optional(v.string()), // diffFile: baseline checkpoint ref
    postRef: v.optional(v.string()), // readFile/diffFile: post-run checkpoint ref; commitPatch: the commit
    query: v.optional(v.string()), // searchFiles: composer @-mention search text
    cursor: v.optional(v.string()), // gitLog: the previous page's nextCursor
    scope: v.optional(cliHistoryScopeValidator), // gitLog: first page's walk (OS-2595); worktreeChanges: "vs main" (OS-2596)
    status: cliWorktreeOpStatusValidator,
    error: v.optional(v.string()),
    resultJson: v.optional(v.string()), // rescan: `{ refs: [...] }`
    storageId: v.optional(v.id("_storage")), // downloadFile: the uploaded blob, deleted with the row
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_profile_and_status", ["profileId", "status"])
    .index("by_storageId", ["storageId"]),

  // Advertised model catalogs, off the session/profile rows those hot paths rewrite
  // (OS-1721). One row per (profile, cliType), read only where models are offered;
  // survives disconnect. See docs/specs/cli-opencode-runtime.md.
  cliRuntimeCatalogs: defineTable({
    profileId: v.id("cliProfiles"),
    // Denormalized from the profile (immutable there) so the composer reads every
    // catalog it needs in one index range, without touching a profile document.
    projectId: v.id("projects"),
    userId: v.id("users"),
    cliType: cliTypeValidator,
    models: v.array(cliCatalogModelValidator),
    reportedAt: v.number(),
  })
    .index("by_profile_and_cliType", ["profileId", "cliType"])
    .index("by_project_and_user", ["projectId", "userId"]),

  // Runtime inventory facts captured from live runs (first key: slash commands from the
  // agent's init event). Generic upsert channel: one row per (profile, cliType, key, pathId),
  // last writer wins, so composers can offer runtime capabilities while the agent is offline.
  // Small + stable inventory only; parameterized live lookups belong to a future RPC channel.
  cliRuntimeFacts: defineTable({
    profileId: v.id("cliProfiles"),
    cliType: cliTypeValidator,
    pathId: v.string(), // cliProfiles.paths entry id the run executed in
    key: v.string(), // fact kind, e.g. "slashCommands"
    payload: v.string(), // JSON payload; shape owned by the key
    reportedAt: v.number(),
  }).index("by_profile_cliType_key_pathId", ["profileId", "cliType", "key", "pathId"]),

  // Pre-aggregated agent spend from CLI thread runs (OS-1132). One row per (project, user,
  // task?, cliType, UTC day) — deliberately WITHOUT a thread dimension so project/task range
  // reads stay bounded regardless of thread count (thread summaries read `threadCostRollups`).
  // An unset taskId means the thread wasn't attached to a task, and the spend still counts
  // toward project/member totals. Its own table so high-frequency cost writes don't
  // invalidate hot-doc subscribers.
  costRollups: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    taskId: v.optional(v.id("tasks")),
    // Deprecated field. Older rows briefly stored threadId on the coarse rollup;
    // a one-time migration cleared it.
    threadId: v.optional(v.id("cliThreads")),
    cliType: cliTypeValidator,
    dayStartMs: v.number(), // UTC midnight
    costUsd: v.number(),
    byModel: v.array(costModelUsageValidator),
    costMetadata: v.optional(costMetadataValidator),
    // Recorded cost events (finished agent runs/batches) folded into this row.
    runCount: v.optional(v.number()),
    updatedAt: v.number(),
  })
    // Upsert identity.
    .index("by_project_user_task_cliType_day", ["projectId", "userId", "taskId", "cliType", "dayStartMs"])
    .index("by_project_and_day", ["projectId", "dayStartMs"])
    .index("by_task_and_day", ["taskId", "dayStartMs"]),

  // Thread-grain companion to `costRollups` (same events, second write):
  // one row per (thread, UTC day), read only by the thread cost summary so
  // its scan is bounded by the thread's active days.
  threadCostRollups: defineTable({
    threadId: v.id("cliThreads"),
    dayStartMs: v.number(), // UTC midnight
    costUsd: v.number(),
    byModel: v.array(costModelUsageValidator),
    costMetadata: v.optional(costMetadataValidator),
    runCount: v.number(),
    updatedAt: v.number(),
  }).index("by_thread_and_day", ["threadId", "dayStartMs"]),

  // Browser-approve login requests for the CLI (OS-1137). Short-lived: a scheduled janitor
  // deletes each row shortly after its TTL, covering abandoned, denied, expired and completed
  // alike. The plaintext key is never stored — `poll` mints it, returns it, and deletes the row.
  cliLoginRequests: defineTable({
    challengeId: v.string(), // public random id carried by the approve link
    userCode: v.optional(v.string()), // short human code (e.g. "WDJB-MJHT") for /device; none on a team token
    verifierHash: v.string(), // SHA-256 hex of the CLI-held verifier
    status: cliLoginRequestStatusValidator,
    hostname: v.optional(v.string()), // shown on the approve page
    // Enrollment: the poll creates an environment instead of a login key. A team one is created
    // approved by the admin's form and binds `environmentId` (cli-team-environments.md).
    purpose: v.optional(v.union(v.literal("environment"), v.literal("team-environment"))),
    mode: v.optional(environmentModeValidator),
    // The CLI's current enrollment, re-enrolled when live and the approver's.
    environmentId: v.optional(v.string()),
    approvedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_challengeId", ["challengeId"])
    .index("by_userCode", ["userCode"])
    // The /start cap counts browser requests only; a team environment keeps one live token.
    .index("by_purpose_and_expiresAt", ["purpose", "expiresAt"])
    .index("by_purpose_and_environmentId", ["purpose", "environmentId"]),

  // Per-user failed /device code lookups (fail-closed brute-force guard on
  // the short userCode; one row per user, window resets after the TTL).
  cliLoginDeviceAttempts: defineTable({
    userId: v.id("users"),
    windowStartedAt: v.number(),
    failedCount: v.number(),
  }).index("by_user", ["userId"]),

  // Dynamically registered OAuth clients (RFC 7591) for the MCP OAuth flow
  // (OS-1192). Public clients only (PKCE, no secret). Rows are inert without
  // a user approval.
  oauthClients: defineTable({
    clientId: v.string(),
    clientName: v.optional(v.string()),
    redirectUris: v.array(v.string()),
    // Set when a user approves an authorization for this client; clients
    // never approved are janitor-deleted after a TTL (registration is
    // unauthenticated, so unused rows must not accumulate).
    lastApprovedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_clientId", ["clientId"])
    // Dedup lookup so repeated registrations reuse the existing client.
    .index("by_clientName", ["clientName"]),

  // One-time OAuth authorization codes minted at consent (OS-1192). Same
  // janitor pattern as cliLoginRequests; the access token (an sk_user_ API
  // key) is minted at /oauth/token exchange and never stored.
  oauthAuthRequests: defineTable({
    code: v.string(), // 256-bit random, single-use
    clientId: v.string(),
    redirectUri: v.string(),
    codeChallenge: v.string(), // PKCE S256 challenge (SHA-256 of verifier, base64url)
    approvedByUserId: v.id("users"),
    createdAt: v.number(),
    expiresAt: v.number(),
  }).index("by_code", ["code"]),

  // User Preferences (one row per user, all UI preferences)
  userPreferences: defineTable({
    userId: v.id("users"),
    threadSortBy: v.optional(threadSortByValidator),
    threadCompactLayout: v.optional(v.boolean()),
    // The PR browser pane's row density, off (full cards) by default.
    pullRequestCompactLayout: v.optional(v.boolean()),
    // Split the thread list into Active/Done sections (OS-1394), on by default
    // since OS-1561 made the collapsed Done section the put-away place. `upsert`
    // persists this explicitly, so the default only reaches rows that never
    // stored it.
    threadGroupDone: v.optional(v.boolean()),
    // List offline profiles under Connected CLIs, on by default.
    threadShowOfflineClis: v.optional(v.boolean()),
    // Deprecated (OS-1382): auto mark-read is always on now that done is an
    // explicit action. Kept optional so existing rows keep validating.
    threadAutoMarkRead: v.optional(v.boolean()),
    // Favorite CLI+model+effort combos pinned in the CLI selector (OS-1208)
    cliFavoriteCombos: v.optional(v.array(cliFavoriteComboValidator)),
    sectionHeaderStyle: v.optional(sectionHeaderStyleValidator),
    sectionColorStyle: v.optional(sectionColorStyleValidator),
    // Schedule a continuation when a run stops at a usage limit (OS-2662), off by default.
    continueAfterUsageLimit: v.optional(v.boolean()),
    // Same, after a transient API error, with backoff (OS-2798).
    continueAfterApiError: v.optional(v.boolean()),
    // When the user dismissed the Getting started card, for every project (docs/specs/getting-started.md).
    gettingStartedDismissedAt: v.optional(v.number()),
    // Projects in the sidebar's pin grid, in order, across organizations (docs/specs/project-pins.md).
    pinnedProjectIds: v.optional(v.array(v.id("projects"))),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // Per-user per-project preferences (one row per user+project)
  userProjectPreferences: defineTable({
    userId: v.id("users"),
    projectId: v.id("projects"),
    // OS-1131: assignment automation starts the thread without the composer
    // dialog. Personal consent — the thread runs as the assigning user.
    agentAutoStart: v.optional(v.boolean()),
    // OS-2414: Generate guide starts the run without the composer.
    guideAutoStart: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_user_and_project", ["userId", "projectId"]),
  // GitHub integration (docs/specs/github-integration.md). A project's
  // authorized link to one code-host repository; generation fences jobs.
  integrationRepositoryLinks: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    repositoryId: v.id("integrationRepositories"),
    provider: integrationProviderValidator,
    github: v.object({ installationId: v.number(), accountLogin: v.string() }),
    status: repositoryLinkStatusValidator,
    generation: v.number(),
    connectedBy: v.id("users"),
    connectedAt: v.number(),
    disconnectedAt: v.optional(v.number()),
    deleteAfter: v.optional(v.number()),
    error: v.optional(v.string()),
  })
    .index("by_projectId_and_status_and_disconnectedAt", ["projectId", "status", "disconnectedAt"])
    .index("by_repositoryId_and_status", ["repositoryId", "status"])
    .index("by_provider_and_githubInstallationId", ["provider", "github.installationId"])
    .index("by_organizationId_and_status", ["organizationId", "status"]),

  // Provider repository metadata, shared by the links of one organization.
  integrationRepositories: defineTable({
    organizationId: v.id("organizations"),
    provider: integrationProviderValidator,
    host: v.string(),
    providerRepositoryId: v.number(),
    owner: v.string(),
    name: v.string(),
    isPrivate: v.boolean(),
    htmlUrl: v.string(),
    syncStatus: repositorySyncStatusValidator,
    importPage: v.optional(v.number()),
    importedCount: v.optional(v.number()),
    leaseToken: v.optional(v.string()),
    leaseClaimedAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    error: v.optional(v.string()),
    // Stored PRs per list tab, kept by every sync commit.
    openCount: v.optional(v.number()),
    closedCount: v.optional(v.number()),
    // While a backfill counts existing rows: the counts cover rows numbered up to this.
    countedThroughNumber: v.optional(v.number()),
    // Reconciliation: the running pass's start, and the start of the last finished one.
    reconcileStartedAt: v.optional(v.number()),
    reconciledAt: v.optional(v.number()),
    // Closed history: the next GitHub page, and every closed PR updated at or after `coveredThrough` is stored.
    history: v.optional(v.object({ nextPage: v.number(), coveredThrough: v.number(), complete: v.boolean() })),
    // The page a history job is importing; identifies its chain like importPage.
    historyRequest: v.optional(v.object({ page: v.number(), requestedAt: v.number() })),
    // When a reconciliation pass first listed every open issue; until then the Issues page says it is importing.
    issuesImportedAt: v.optional(v.number()),
    // The issue counterparts of the PR counts, backfill bound, and closed history above.
    issueOpenCount: v.optional(v.number()),
    issueClosedCount: v.optional(v.number()),
    issueCountedThroughNumber: v.optional(v.number()),
    issueHistory: v.optional(v.object({ nextPage: v.number(), coveredThrough: v.number(), complete: v.boolean() })),
    issueHistoryRequest: v.optional(v.object({ page: v.number(), requestedAt: v.number() })),
    // GitHub's rate limit asked the sidebar's merge status reads to wait until then (docs/specs/github-integration.md#merge-status-in-the-sidebar).
    mergeStatusNotBefore: v.optional(v.number()),
  })
    .index("by_provider_and_host_and_providerRepositoryId_and_organizationId", [
      "provider",
      "host",
      "providerRepositoryId",
      "organizationId",
    ]),

  integrationPullRequests: defineTable({
    repositoryId: v.id("integrationRepositories"),
    ...normalizedPullRequestValidator.fields,
    syncedAt: v.number(),
    // Sidebar merge status (docs/specs/github-integration.md#merge-status-in-the-sidebar): the last read, when a read
    // was last asked for (a lease against duplicate reads), and when an event last made it stale.
    mergeStatus: v.optional(mergeStatusValidator),
    mergeStatusRequestedAt: v.optional(v.number()),
    mergeStatusStaleAt: v.optional(v.number()),
  })
    .index("by_repositoryId_and_number", ["repositoryId", "number"])
    .index("by_repositoryId_and_headSha_and_state", ["repositoryId", "headSha", "state"])
    .index("by_repositoryId_and_state_and_providerUpdatedAt", ["repositoryId", "state", "providerUpdatedAt"])
    .index("by_repositoryId_and_state_and_providerCreatedAt", ["repositoryId", "state", "providerCreatedAt"])
    .index("by_repositoryId_and_stackId", ["repositoryId", "stack.id"]),

  // Open issues of a repository, plus rows that closed after they were stored (docs/specs/github-issues.md#storage).
  integrationIssues: defineTable({
    repositoryId: v.id("integrationRepositories"),
    ...normalizedIssueValidator.fields,
    syncedAt: v.number(),
    // Each project's Tracked issue task, mirrored from integrationTrackedIssues (docs/specs/github-issues.md#storage).
    trackedTasks: v.optional(v.array(trackedTaskValidator)),
    // PRs an agent linked, mirrored from integrationIssuePullRequests (docs/specs/github-issues.md#linked-pull-requests).
    linkedPullRequests: v.optional(v.array(linkedPullRequestValidator)),
    // The label names as the sync last read them; Convoy's label writes leave them, so the sync alone sees a label added
    // (docs/specs/automations.md#github-transitions). Absent on rows synced before: `labels` stands in.
    syncedLabels: v.optional(v.array(v.string())),
  })
    .index("by_repositoryId_and_number", ["repositoryId", "number"])
    .index("by_repositoryId_and_state_and_providerUpdatedAt", ["repositoryId", "state", "providerUpdatedAt"])
    .index("by_repositoryId_and_state_and_providerCreatedAt", ["repositoryId", "state", "providerCreatedAt"]),

  // A PR linked to an issue: the source of truth for the row's linkedPullRequests, deleted with the issue row.
  // Indexed by PR so a PR sync finds the issue rows to update (docs/specs/github-issues.md#linked-pull-requests).
  integrationIssuePullRequests: defineTable({
    repositoryId: v.id("integrationRepositories"),
    pullRequestNumber: v.number(),
    issueNumber: v.number(),
  })
    .index("by_repositoryId_and_pullRequestNumber", ["repositoryId", "pullRequestNumber"])
    .index("by_repositoryId_and_issueNumber", ["repositoryId", "issueNumber"]),

  // A Tracked issue: an Issue linked to a Task, one per project (docs/specs/github-issues.md#tracked-issues).
  // Keyed by the provider's repository identity, not the repository row a purge deletes, so it outlives both.
  integrationTrackedIssues: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    provider: integrationProviderValidator,
    host: v.string(),
    providerRepositoryId: v.number(),
    number: v.number(),
    taskId: v.id("tasks"),
    // As of the import, for task detail: `owner/name`, the title, and the issue's GitHub URL.
    repository: v.string(),
    title: v.string(),
    url: v.string(),
    createdAt: v.number(),
  })
    .index("by_taskId", ["taskId"])
    // The tenant first, so a public issue tracked in other organizations never crowds the range; one row per project.
    .index("by_organizationId_and_providerRepositoryId_and_number", ["organizationId", "providerRepositoryId", "number"]),

  // Runs badges on an issue row: one row per thread whose Attached issue it is, synced like agentThreadWork
  // (docs/specs/github-issues.md#storage). Keyed by the lowercased `owner/name#n`, as `cliThreads.attachedIssue` is.
  integrationIssueThreads: defineTable({
    projectId: v.id("projects"),
    ref: v.string(),
    threadId: v.id("cliThreads"),
    // The title and the owner's name, snapshotted like agentThreadWork's, for a teammate's info row.
    threadTitle: v.string(),
    userName: v.string(),
    cliType: cliTypeValidator,
    status: cliThreadStatusValidator,
    updatedAt: v.number(),
  })
    .index("by_threadId", ["threadId"])
    .index("by_projectId_and_ref_and_updatedAt", ["projectId", "ref", "updatedAt"]),

  // A Guide: an agent-written walkthrough of one PR revision (docs/specs/github-integration.md → Guides).
  // Owned by the project, so another project linking the same repository never sees it.
  integrationPullRequestGuides: defineTable({
    projectId: v.id("projects"),
    repositoryId: v.id("integrationRepositories"),
    number: v.number(),
    requesterId: v.id("users"),
    threadId: v.id("cliThreads"),
    status: guideStatusValidator,
    // The stored PR's revision when the Guide was requested.
    baseSha: v.string(),
    headSha: v.string(),
    cliType: cliTypeValidator,
    cliModel: v.optional(cliModelValidator),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
    // Why a failed Guide failed: the agent's note, the run's error, or that the run ended without a submit.
    failureReason: v.optional(v.string()),
    // A Follow-up guide's base (OS-2417), copied at the request so the bar still names it once the base is deleted.
    base: v.optional(v.object({ guideId: v.id("integrationPullRequestGuides"), requesterId: v.id("users"), headSha: v.string() })),
    // A ready follow-up's step counts, for its bar.
    changes: v.optional(guideChangesValidator),
  })
    // `createdAt` orders the menu: a Retry restamps it, so the retried Guide lists as the newest.
    .index("by_projectId_and_repositoryId_and_number_and_createdAt", ["projectId", "repositoryId", "number", "createdAt"])
    .index("by_threadId", ["threadId"]),

  // A thread's watch on its Attached pull request (docs/specs/pull-request-watch.md). Apart from
  // `cliThreads`, which every thread list subscribes to, since each evaluation writes it.
  integrationPullRequestWatches: defineTable({
    threadId: v.id("cliThreads"),
    projectId: v.id("projects"),
    repositoryId: v.id("integrationRepositories"),
    number: v.number(),
    startedAt: v.number(),
    // What was reported for the PR's current head: a push starts over.
    headSha: v.string(),
    failedChecks: v.array(v.string()),
    passedReported: v.optional(v.literal(true)),
    // How many checks that pass covered: more on the same head make the next one news. Absent on older rows.
    passedChecks: v.optional(v.number()),
    // Since when the head has had no check but Convoy's own; absent once one came or the agent was told (OS-3402).
    checksAwaitedSince: v.optional(v.number()),
    // A failure came while checks still ran: "Checks finished" is owed when they end.
    finishOwed: v.optional(v.literal(true)),
    // Not head-bound: a push that leaves the conflict in place is no news.
    conflicts: v.optional(v.literal(true)),
    // The time of the one evaluation scheduled or under way, and its token: a burst of events schedules one.
    evaluateAt: v.optional(v.number()),
    // An event came while that evaluation read GitHub, so another follows it.
    eventDuringRead: v.optional(v.literal(true)),
    evaluatedAt: v.number(),
    // GitHub was still computing mergeability, so one follow-up read is on its way.
    mergeableRecheck: v.optional(v.literal(true)),
    // Failed reads in a row; the fifth ends the watch. A rate limit doesn't count.
    readFailures: v.optional(v.number()),
    // Comments and reviews up to this time were read; absent until the first read.
    seenThrough: v.optional(v.number()),
    // Comments and reviews read after `seenThrough`, so the next read's overlap reports none twice.
    seenIds: v.optional(v.array(v.string())),
    // Messages in a row with only comments; the tenth ends the watch.
    commentOnlyWakes: v.optional(v.number()),
    // GitHub's auto-merge was on at the last read, so turning it off is news.
    autoMerge: v.optional(v.literal(true)),
  })
    .index("by_threadId", ["threadId"])
    .index("by_repositoryId_and_number", ["repositoryId", "number"])
    .index("by_repositoryId_and_headSha", ["repositoryId", "headSha"])
    .index("by_evaluatedAt", ["evaluatedAt"]),

  // A ready Guide's steps, up to 800 KB, apart from its row so the Guide menu never reads them.
  integrationPullRequestGuideSteps: defineTable({
    guideId: v.id("integrationPullRequestGuides"),
    steps: v.array(guideStepValidator),
    // A follow-up's base steps it left out (OS-2417).
    removedStepTitles: v.optional(v.array(v.string())),
  }).index("by_guideId", ["guideId"]),

  // The Guide prompt a Guide was written with (OS-2416), stored at its request; no row = the built-in default.
  integrationPullRequestGuidePrompts: defineTable({
    guideId: v.id("integrationPullRequestGuides"),
    prompt: v.string(),
  }).index("by_guideId", ["guideId"]),

  // A project's Guide prompt, its own guide instructions (OS-2416); no row = the built-in default.
  integrationGuidePrompts: defineTable({
    projectId: v.id("projects"),
    prompt: v.string(),
    updatedBy: v.id("users"),
    updatedAt: v.number(),
  }).index("by_projectId", ["projectId"]),

  // A file a member attached to a GitHub comment (OS-2172). Its storage URL is the comment's public link,
  // so a posted row keeps the blob forever; an unposted one is the uploader's to discard.
  integrationCommentFiles: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    storageId: v.id("_storage"),
    fileName: v.string(),
    contentType: v.string(),
    createdAt: v.number(),
    postedAt: v.optional(v.number()),
  }).index("by_storageId", ["storageId"]),

  // A member's Linked GitHub account in one organization: the user-to-server
  // tokens Convoy writes with, encrypted (docs/specs/github-integration.md → GitHub accounts and permissions).
  integrationLinkedAccounts: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    provider: integrationProviderValidator,
    status: linkedAccountStatusValidator,
    github: v.object({
      userId: v.number(),
      login: v.string(),
      avatarUrl: v.optional(v.string()),
      encryptedAccessToken: v.string(),
      // Absent when the App doesn't expire tokens; then there is no refresh token either.
      accessTokenExpiresAt: v.optional(v.number()),
      encryptedRefreshToken: v.optional(v.string()),
      // Held while one caller refreshes, since a refresh rotates both tokens.
      refreshLeaseUntil: v.optional(v.number()),
    }),
    linkedAt: v.number(),
  })
    .index("by_userId_and_organizationId_and_provider", ["userId", "organizationId", "provider"])
    .index("by_provider_and_githubUserId_and_organizationId", ["provider", "github.userId", "organizationId"]),

  // A 10-minute connect flow bound to one user and project. The encrypted
  // user token lets repository selection recheck GitHub admin permission.
  integrationSetups: defineTable({
    userId: v.id("users"),
    projectId: v.id("projects"),
    provider: integrationProviderValidator,
    stateHash: v.string(),
    expiresAt: v.number(),
    status: integrationSetupStatusValidator,
    github: v.object({ encryptedToken: v.optional(v.string()) }),
    /** The app page to reopen the picker on, checked by `isAppPath`. */
    returnTo: v.optional(v.string()),
  })
    .index("by_provider_and_stateHash", ["provider", "stateHash"])
    .index("by_provider_and_userId_and_projectId", ["provider", "userId", "projectId"]),
});
