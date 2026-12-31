import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "notifications retention sweep",
  { hourUTC: 4, minuteUTC: 13 },
  internal.notifications.core.retentionSweep,
  {}
);

crons.cron(
  "pending upload retention sweep",
  "41 4 * * *",
  internal.cli.messages.pendingUploadRetentionSweep,
  {}
);

crons.cron("api key expiry sweep", "27 4 * * *", internal.apiKeys.core.sweepExpiredKeys, {});

// GitHub integration repair for missed webhooks (docs/specs/github-integration.md#reconciliation).
crons.interval("github integration reconciliation", { minutes: 15 }, internal.integrations.github.sync.reconcile, {});

// Pull request watches no webhook reached: missed deliveries, base-branch pushes (docs/specs/pull-request-watch.md).
// Keep in step with WATCH_IDLE_CRON_MINUTES; most runs find no idle watch.
crons.interval("pull request watch idle evaluation", { minutes: 1 }, internal.integrations.github.pullRequestWatches.evaluateIdle, {});

// CLI online status (OS-2549): flips silent sessions offline, deletes long-offline ones.
crons.interval("cli offline session sweep", { seconds: 30 }, internal.cli.sessions.sweepOfflineSessions, {});

// Recurring task slots (docs/specs/recurring-tasks.md#mechanism); an idle tick is one empty index read.
crons.interval("recurring task slots", { minutes: 5 }, internal.tasks.recurrences.core.tick, {});

// Archives closed tasks past their project's wait (docs/specs/task-auto-archive.md); projects without the setting cost no read.
crons.cron("task auto-archive", "7 5 * * *", internal.tasks.autoArchive.core.sweep, {});

// What connected services reported, a week later (docs/specs/connectors.md#receiving-an-event).
crons.cron("connection event retention sweep", "53 4 * * *", internal.integrations.events.purge, {});

export default crons;
