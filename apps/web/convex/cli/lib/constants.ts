import { MAX_ATTACHMENT_SIZE, MAX_ATTACHMENT_SIZE_MB } from "../../lib/constants";

/**
 * Shared constants for CLI endpoints and sessions.
 */

/** A profile key: also safe to paste into a shell command. */
export const PROFILE_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,79}$/;

// The offline sweep flips a session offline after this long without a heartbeat (OS-2549).
export const ONLINE_THRESHOLD_MS = 60 * 1000; // 60 seconds

// The offline sweep disconnects (deletes) a session offline this long.
export const VISIBLE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

// Rows the offline sweep handles per tick, per phase.
export const OFFLINE_SWEEP_BATCH = 50;

// Repos one configured path may report; the CLI caps its scan at the same count.
export const MAX_PROFILE_REPOS = 128;

// Frequency for chat streaming watchdog checks
export const STREAM_WATCHDOG_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes

// Shared disconnect reasons for interrupted streaming recovery paths
export const STREAM_DISCONNECT_REASON =
  "CLI disconnected during response generation";
export const STREAM_SESSION_REPLACED_REASON =
  "CLI session replaced by a new connection";
export const STREAM_CLAIM_LEASE_EXPIRED_REASON =
  "CLI claim lease expired during response generation";
export const STREAM_CLAIM_RELEASED_REASON =
  "CLI claim released before response completion";
export const STREAM_CANCELLED_BY_USER_REASON = "Response stopped by user";
/** The CLI's refusal of a Copilot command in a thread with no session; the same text as its `commandNeedsSessionMessage`. */
export const COPILOT_COMMAND_NEEDS_SESSION_REASON =
  "Copilot runs slash commands only after the thread's first reply. Send an ordinary message first, then the command.";
/** The CLI's refusal of images Copilot doesn't advertise; the same text as its `imagesUnsupportedMessage`. */
export const COPILOT_IMAGES_UNSUPPORTED_REASON =
  "Copilot on this machine doesn't accept images, so it would not see the ones attached to this message. Update Copilot, or send the message without images.";
export const STREAM_THREAD_DELETED_REASON =
  "CLI thread deleted during response generation";
export const STREAM_PROFILE_DELETED_REASON =
  "CLI profile deleted";
export const STREAM_ENVIRONMENT_DELETED_REASON = "Environment deleted";
export const STREAM_SPACE_REMOVED_REASON = "Workspace removed by an admin";

/**
 * How many message envelopes a thread view loads. Threads have no length ceiling and
 * `listEnvelopesByThread` stays subscribed while the view is open, so an unbounded
 * read there is re-paid on every message write in the thread (OS-1600).
 *
 * The whole window is one subscription read set, so any write to a message in it
 * re-reads all of them — the window size is a direct multiplier (OS-1719). A
 * steady-state flush no longer writes a message doc (OS-1729), so raising it back
 * now waits on re-measured read volume rather than on that fix. 50 still
 * exceeds what the client's render budget reveals without ~10 "Show more" clicks.
 */
export const ENVELOPE_WINDOW_LIMIT = 50;

/** Largest blob a `downloadFile` op may complete with (OS-2050); the CLI checks before reading. Same as the attachment cap. */
export const MAX_DOWNLOAD_FILE_MB = MAX_ATTACHMENT_SIZE_MB;
export const MAX_DOWNLOAD_FILE_BYTES = MAX_ATTACHMENT_SIZE;
/** Cap on `revertWorkingTree`'s file list (OS-2234). */
export const MAX_REVERT_ALL_FILES = 2000;

/** Unsent composer uploads older than this are swept (OS-2141). Matches the web draft TTL. */
export const PENDING_UPLOAD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const PENDING_UPLOAD_SWEEP_BATCH = 200;

/** Worktree setup scripts (docs/specs/cli-worktrees.md#worktree-setup-scripts). */
export const MAX_WORKTREE_SETUP_SCRIPT_LENGTH = 10_000;
export const MAX_WORKTREE_SETUPS_PER_PROJECT = 100;

/** Unsent scheduled messages per thread; bounds the thread view's read (docs/specs/scheduled-thread-messages.md). */
export const MAX_PENDING_SCHEDULED_MESSAGES = 20;
/** A self-scheduled send this soon would be the OS-1890 self-send loop. */
export const MIN_SELF_SCHEDULE_DELAY_MS = 5 * 60 * 1000;
/** Inside the scheduler's own limit, so a far `sendAt` fails with a domain error. */
export const MAX_SCHEDULE_HORIZON_MS = 365 * 24 * 60 * 60 * 1000;
/** Bounds the bytes `listPending` streams to the thread view. */
export const MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH = 10_000;

/** What an automatic continuation sends (docs/specs/scheduled-thread-messages.md#usage-limit-continuation). */
export const CONTINUATION_CONTENT = "Continue where you stopped.";
export const USAGE_LIMIT_CONTINUATION_AFTER_RESET_MS = 5 * 60 * 1000;
/** When the CLI reported no reset time. */
export const USAGE_LIMIT_CONTINUATION_FALLBACK_DELAY_MS = 60 * 60 * 1000;
export const MAX_USAGE_LIMIT_CONTINUATIONS = 3;
export const USAGE_LIMIT_CONTINUATION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** API-error continuation (OS-2798): attempt n waits the nth delay; the length is the cap. */
export const API_ERROR_CONTINUATION_DELAYS_MS = [5, 10, 15, 15, 15, 15].map((minutes) => minutes * 60 * 1000);
/** Holds one streak: the delays plus the failing runs between them. */
export const API_ERROR_CONTINUATION_WINDOW_MS = 3 * 60 * 60 * 1000;

/** Automatic worktree cleanup (docs/specs/cli-worktrees.md#automatic-cleanup). */
export const WORKTREE_CLEANUP_DEFAULT_IDLE_DAYS = 7;
export const WORKTREE_CLEANUP_MAX_IDLE_DAYS = 30;
export const WORKTREE_CLEANUP_DONE_DELAY_MS = 24 * 60 * 60 * 1000;
/** Free disk space, in percent, under which the oldest idle worktrees go first. */
export const WORKTREE_CLEANUP_DISK_FREE_PERCENT = 15;
/** 3 × the project's parallel runs, at the default of 10 until OS-2692 makes that a setting. */
export const WORKTREE_CLEANUP_PROJECT_CAP = 30;
/** The most uncommitted changes cleanup saves (the CLI mirrors it); a worktree with more stays and is flagged. */
export const WORKTREE_SAVED_CHANGES_MAX_BYTES = 5 * 1024 * 1024;
/** Cap and disk pressure never take a worktree used in the last hour. */
export const WORKTREE_CLEANUP_MIN_IDLE_MS = 60 * 60 * 1000;
/** Threads one worktree can hold for cleanup; a checkout with more is left alone. */
export const WORKTREE_CLEANUP_MAX_THREADS = 50;
