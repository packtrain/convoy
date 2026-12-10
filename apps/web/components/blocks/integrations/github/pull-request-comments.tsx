"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { Github, MessageSquare, MessageSquareMore, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { CommentInput, type CommentMention } from "@/components/blocks/tasks/comments";
import { ComposerModeButton, ComposerModes, type TimelineComposerMode } from "@/components/blocks/tasks/task-timeline";
import { Spinner } from "@/components/custom/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useStorageUploadQueue } from "@/hooks/uploads/use-storage-upload-queue";
import { readLocalString, removeLocalValue, writeLocalString } from "@/lib/browser/local-storage";
import { showConvexErrorToast } from "@/lib/errors";
import type { RouteTarget } from "@/lib/navigation";
import { getContentType } from "@/lib/tasks/files";
import { GithubMarkdown } from "./github-markdown";
import { useConnectGithubAccount, useConnectGithubPrompt, useLinkedGithubAccounts } from "./linked-github-account";
import type { PullRequestOverview } from "./types";

// Conversation comments written as the member's Linked GitHub account (docs/specs/github-integration.md → GitHub accounts and permissions).

type Comments = PullRequestOverview["comments"];
/** Applies GitHub's answer to a write to the held Overview. */
export type CommentsChange = (update: (comments: Comments) => Comments) => void;
type Permission = FunctionReturnType<typeof api.integrations.github.accounts.readRepositoryPermission>;

const ago = (at: number) => formatDistanceToNow(at, { addSuffix: true });

/** The member's account in this organization, its role on the repository (read once per open), and the comment writes. */
export function useGithubCommenting({
  projectId,
  repositoryId,
  number,
  organizationSlug,
  archived,
  returnTo,
  onCommentsChange,
}: {
  projectId: Id<"projects">;
  repositoryId: string;
  number: number;
  organizationSlug: string;
  /** Archiving locks the conversation: no new comments, edits, or deletes. */
  archived: boolean;
  /** The PR, so Connect comes back to it. */
  returnTo: RouteTarget;
  onCommentsChange: CommentsChange;
}) {
  const accounts = useLinkedGithubAccounts();
  const organization = accounts?.configured ? accounts.organizations.find((candidate) => candidate.organizationSlug === organizationSlug) : undefined;
  const account = organization?.account ?? null;
  const connect = useConnectGithubPrompt(organization, returnTo);
  const active = account?.status === "active";
  const readPermission = useAction(api.integrations.github.accounts.readRepositoryPermission);
  const createComment = useAction(api.integrations.github.comments.create);
  const updateComment = useAction(api.integrations.github.comments.update);
  const removeComment = useAction(api.integrations.github.comments.remove);
  const key = `${repositoryId}#${number}@${account?.githubUserId ?? ""}`;
  const [permission, setPermission] = useState<{ key: string; value: Permission }>();

  useEffect(() => {
    if (!active) return;
    let live = true;
    readPermission({ projectId, repositoryId, number }).then(
      (value) => live && setPermission({ key, value }),
      () => live && setPermission({ key, value: null })
    );
    return () => {
      live = false;
    };
  }, [active, key, number, projectId, readPermission, repositoryId]);

  const target = { projectId, repositoryId, number };
  const report = (fallback: string) => (error: unknown) => {
    showConvexErrorToast(error, fallback);
    throw error;
  };
  const role = active && permission?.key === key ? permission.value : null;
  return {
    projectId,
    organization,
    account,
    /** The connect popup, for actions that run as the member without an active account. */
    connect,
    /** The account's role on the repository; null while unknown, which still allows writing: GitHub has the last word. */
    role,
    /** Null (unknown) still allows writing: GitHub has the last word. */
    noAccess: role === "none",
    archived,
    viewerId: active && !archived ? account.githubUserId : null,
    /** `files`: uploads registered with `useCommentFiles`; the comment links them. */
    post: (body: string, files: Id<"_storage">[] = []) =>
      createComment({ ...target, body, files })
        // Keyed by id, so replaying it over a read that already has it adds nothing.
        .then((comment) => onCommentsChange((comments) => [...comments.filter((existing) => existing.id !== comment.id), comment]))
        .catch(report("Could not post the comment")),
    edit: (commentId: number, body: string) =>
      updateComment({ ...target, commentId, body })
        .then((comment) => onCommentsChange((comments) => comments.map((existing) => (existing.id === commentId ? comment : existing))))
        .catch(report("Could not save the comment")),
    remove: (commentId: number) =>
      removeComment({ ...target, commentId })
        .then(() => onCommentsChange((comments) => comments.filter((existing) => existing.id !== commentId)))
        .catch(report("Could not delete the comment")),
  };
}

export type GithubCommenting = ReturnType<typeof useGithubCommenting>;

/** What `@` draws on: a PR's Overview, or an issue's, which has no reviews. */
type MentionSource = Pick<PullRequestOverview, "assignees" | "comments"> & Partial<Pick<PullRequestOverview, "reviews" | "requestedReviewers" | "reviewComments">>;

/** Who `@` offers: the author, reviewers, assignees, then commenters, without bots. */
export function mentionCandidates(overview: MentionSource | null, author: string): CommentMention[] {
  const avatars = new Map<string, string | null>();
  for (const person of [...(overview?.assignees ?? []), ...(overview?.reviews ?? []), ...(overview?.comments ?? []), ...(overview?.reviewComments ?? [])]) {
    const [login, avatarUrl] = "login" in person ? [person.login, person.avatarUrl] : [person.author, person.authorAvatarUrl];
    if (avatarUrl) avatars.set(login, avatarUrl);
  }
  const logins = [
    author,
    ...(overview?.reviews?.map((review) => review.author) ?? []),
    ...(overview?.requestedReviewers ?? []),
    ...(overview?.assignees.map(({ login }) => login) ?? []),
    ...(overview?.comments.map((comment) => comment.author) ?? []),
    ...(overview?.reviewComments?.map((comment) => comment.author) ?? []),
  ];
  return [...new Set(logins)]
    .filter((login) => !login.endsWith("[bot]"))
    .map((login) => ({ login, avatarUrl: avatars.get(login) ?? null }));
}

/**
 * Activity's composer, as in the task timeline: the two mode buttons over the comment side or the
 * thread side. Without a Linked GitHub account the comment mode connects one instead. Without
 * `threadComposer` it is the comment side alone.
 */
export function PullRequestActivityComposer({
  commenting,
  threadComposer,
  threadOpen,
  mode,
  onModeChange,
  returnTo,
  draftKey,
  mentions,
}: {
  commenting: GithubCommenting;
  /** A collapsible `TaskThreadComposer`. */
  threadComposer?: ReactNode;
  /** The thread composer's open state, which hides Activity's header under its tray. */
  threadOpen?: boolean;
  mode?: TimelineComposerMode;
  onModeChange?: (mode: TimelineComposerMode) => void;
  /** The PR, so Connect comes back to it with both drafts kept. */
  returnTo: RouteTarget;
  /** Where the PR's comment drafts live in local storage; each member's sits under their GitHub account id. */
  draftKey: string;
  mentions: CommentMention[];
}) {
  const { connect, connecting } = useConnectGithubAccount();
  const { organization, account, noAccess, archived } = commenting;
  const canComment = account?.status === "active" && !noAccess && !archived;
  const resolved = !threadComposer ? "comment" : canComment ? (mode ?? "thread") : "thread";
  const blocked = (label: string) => <ComposerModeButton icon={Github} label={label} active={false} disabled />;
  const connectMode = (label: string) =>
    organization ? (
      <ComposerModeButton icon={Github} label={label} active={false} disabled={connecting} onClick={() => connect(organization.organizationId, returnTo)} />
    ) : null;
  const commentMode = !organization
    ? null
    : archived
      ? blocked("This pull request is archived. Unarchive it to comment.")
      : !account
        ? connectMode("Connect GitHub to comment")
        : account.status === "reconnect"
          ? connectMode("Reconnect GitHub to comment")
          : noAccess
            ? blocked(`@${account.login} has no access to this repository on GitHub`)
            : <ComposerModeButton icon={MessageSquare} label="Add comment" active={resolved === "comment"} onClick={() => onModeChange?.("comment")} />;
  // Both stay mounted, so switching keeps each draft.
  return (
    <div data-composer-open={(threadOpen && resolved === "thread") || undefined} className="py-3">
      {commentMode ? (
        <ComposerModes>
          {threadComposer ? (
            <ComposerModeButton icon={MessageSquareMore} label="Start a thread" active={resolved === "thread"} onClick={() => onModeChange?.("thread")} />
          ) : null}
          {commentMode}
        </ComposerModes>
      ) : null}
      {canComment ? (
        <div className={resolved === "comment" ? "block" : "hidden"}>
          {/* Keyed by member, so another member signing in on this browser never sees the draft. */}
          <CommentDraft
            key={account.githubUserId}
            projectId={commenting.projectId}
            storageKey={`${draftKey}:${account.githubUserId}`}
            onSubmit={commenting.post}
            mentions={mentions}
            login={account.login}
          />
        </div>
      ) : null}
      {threadComposer ? <div className={resolved === "thread" ? "block" : "hidden"}>{threadComposer}</div> : null}
    </div>
  );
}

/** A draft's files: uploaded, registered as the member's, and discarded when removed or left unsent. */
function useCommentFiles(projectId: Id<"projects">) {
  const generateUploadUrl = useMutation(api.integrations.github.comments.generateUploadUrl);
  const registerUpload = useMutation(api.integrations.github.comments.registerUpload);
  const discardUpload = useMutation(api.integrations.github.comments.discardUpload);
  // Best effort: a blob left behind costs storage, not correctness.
  const discard = (storageId: Id<"_storage">) => void discardUpload({ projectId, storageId }).catch(() => null);
  const { uploads, uploadFiles, removeUpload, getUploadsSnapshot } = useStorageUploadQueue({
    getUploadUrl: () => generateUploadUrl({ projectId }),
    registerUpload: (storageId, file) => registerUpload({ projectId, storageId, fileName: file.name, contentType: getContentType(file) }),
    onAbandonedUpload: ({ storageId }) => discard(storageId),
    autoRemoveDelay: 0,
    errorRemoveDelay: 0,
  });

  useEffect(
    () => () => {
      for (const { storageId } of getUploadsSnapshot()) if (storageId) void discardUpload({ projectId, storageId }).catch(() => null);
    },
    [discardUpload, getUploadsSnapshot, projectId]
  );

  return {
    pending: uploads.map(({ id, fileName, fileSize, contentType, status, error }) => ({
      id,
      fileName,
      fileSize,
      contentType,
      status: status === "done" ? ("uploaded" as const) : status === "error" ? ("error" as const) : ("uploading" as const),
      error,
    })),
    add: (files: File[]) => void uploadFiles(files),
    remove: (id: string) => {
      const storageId = getUploadsSnapshot().find((item) => item.id === id)?.storageId;
      if (storageId) discard(storageId);
      removeUpload(id);
    },
    /** The finished uploads, for a send. */
    uploaded: () => getUploadsSnapshot().flatMap(({ id, status, storageId }) => (status === "done" && storageId ? [{ id, storageId }] : [])),
    /** Drops what a comment now links, keeping files added while it posted. */
    sent: (files: { id: string }[]) => files.forEach(({ id }) => removeUpload(id)),
  };
}

/** The comment input over a draft kept in local storage, so it outlives Reconnect and the trip to GitHub. Files aren't kept. */
function CommentDraft({
  projectId,
  storageKey,
  onSubmit,
  mentions,
  login,
}: {
  projectId: Id<"projects">;
  storageKey: string;
  onSubmit: (body: string, files: Id<"_storage">[]) => Promise<void>;
  mentions: CommentMention[];
  /** The member's GitHub login, named in the open input's tray. */
  login: string;
}) {
  const [draft, setDraft] = useState(() => readLocalString(storageKey) ?? "");
  const files = useCommentFiles(projectId);
  const save = (value: string) => {
    setDraft(value);
    if (value) writeLocalString(storageKey, value);
    else removeLocalValue(storageKey);
  };
  return (
    <>
      <CommentInput
        placeholder="Leave a comment on GitHub..."
        value={draft}
        onValueChange={save}
        onSubmit={(body) => {
          const sending = files.uploaded();
          return onSubmit(body, sending.map(({ storageId }) => storageId)).then(() => files.sent(sending));
        }}
        mentions={mentions}
        pendingAttachments={files.pending}
        onAddFiles={files.add}
        onRemoveAttachment={files.remove}
        collapsible
        tray={
          <>
            <Github className="size-3.5" />
            Comments on GitHub as {login}
          </>
        }
      />
      {files.pending.length ? (
        <p className="mt-1 pl-[7px] text-xs text-muted-foreground">
          Files get a public link. Anyone who can see this comment can open them, on a public repository anyone at all.
        </p>
      ) : null}
    </>
  );
}

export type QuoteLine = PullRequestOverview["reviewComments"][number]["quote"][number];

const QUOTE_ROWS: Record<QuoteLine["kind"], { sign: string; className: string }> = {
  add: { sign: "+", className: "bg-success/10" },
  del: { sign: "-", className: "bg-destructive/10" },
  context: { sign: " ", className: "" },
};

function quoteLabel({ line, lines }: { line: number | null; lines: QuoteLine[] }) {
  const numbers = lines.flatMap((quoted) => (quoted.number === null ? [] : [quoted.number]));
  const [first, last] = [numbers[0] ?? line, numbers.at(-1) ?? line];
  if (first === null || last === null) return "";
  return first === last ? `Line ${last}` : `Lines ${first}–${last}`;
}

type Quote = { path: string; line: number | null; lines: QuoteLine[] };

/** GitHub's inline-comment header: the file, its lines, and the quoted code. */
function CommentQuote({ quote }: { quote: Quote }) {
  return (
    <figure className="my-2 overflow-hidden rounded-lg border">
      <header className="flex min-w-0 items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
        <span className="min-w-0 truncate font-mono">{quote.path}</span>
        <span className="shrink-0 text-muted-foreground">{quoteLabel(quote)}</span>
      </header>
      {quote.lines.length ? (
        <table className="w-full font-mono text-xs">
          <tbody>
            {quote.lines.map((quoted, index) => (
              <tr key={index} className={QUOTE_ROWS[quoted.kind].className}>
                <td className="w-10 px-2 py-0.5 text-right align-top text-muted-foreground select-none">{quoted.number ?? ""}</td>
                <td className="px-2 py-0.5 break-all whitespace-pre-wrap">
                  <span className="select-none">{QUOTE_ROWS[quoted.kind].sign}</span>
                  {quoted.text}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </figure>
  );
}

/**
 * A comment's or a description's markdown in a textarea, with Cancel and Save (or ⌘/Ctrl+Enter).
 * Saving nothing new closes it; a failed save keeps the text. `allowEmpty` lets a description be cleared.
 */
export function MarkdownEditor({
  label,
  initial,
  allowEmpty = false,
  onSave,
  onDone,
}: {
  label: string;
  initial: string;
  allowEmpty?: boolean;
  /** Rejects when the write failed; it reports the failure itself. */
  onSave: (body: string) => Promise<void>;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const empty = !draft.trim();
  const save = async () => {
    if (busy) return;
    // Exact compare: leading spaces are markdown (an indented code block).
    if ((empty && !allowEmpty) || draft === initial) return onDone();
    setBusy(true);
    try {
      await onSave(draft);
      onDone();
    } catch {
      // The write reported its failure; keep what the member typed.
    } finally {
      setBusy(false);
    }
  };
  return (
    <InputGroup>
      <InputGroupTextarea
        aria-label={label}
        value={draft}
        // Text typed during a save would be lost when it lands.
        readOnly={busy}
        autoFocus
        rows={3}
        className="min-h-0 text-sm"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          } else if (event.key === "Escape" && !busy) onDone();
        }}
      />
      <InputGroupAddon align="block-end">
        <InputGroupButton className="ml-auto" disabled={busy} onClick={onDone}>
          Cancel
        </InputGroupButton>
        <InputGroupButton variant="default" disabled={busy || (empty && !allowEmpty)} onClick={() => void save()}>
          {busy ? <Spinner className="size-3.5" /> : null}
          Save
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** One comment in Activity; `own` adds Edit and Delete for the viewer's conversation comments. */
export function ActivityComment({
  comment,
  own,
}: {
  comment: { author: string; authorAvatarUrl: string | null; body: string; url: string; at: number; action?: string; quote?: Quote };
  own?: { onSave: (body: string) => Promise<void>; onDelete: () => Promise<void> };
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (write: () => Promise<void>) => {
    setBusy(true);
    try {
      await write();
      return true;
    } catch {
      // The write reported its failure; keep what the member typed.
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    // As the task timeline's CommentItem: a small avatar on the rail column beside the name, the body full width under it.
    <article className="group py-3 pl-1">
      <div className="mb-1.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <Avatar className="size-5 shrink-0">
          <AvatarImage src={comment.authorAvatarUrl ?? undefined} />
          <AvatarFallback className="text-[10px]">{comment.author.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 truncate">
          <span className="text-sm font-medium text-foreground">{comment.author}</span>
          {comment.action ? ` ${comment.action}` : null}
        </span>
        <a href={comment.url} target="_blank" rel="noreferrer" className="shrink-0 hover:underline">
          {ago(comment.at)}
        </a>
        {own && !editing ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Comment actions"
                className="-my-1 ml-auto size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setEditing(true)}>
                <Pencil className="mr-2 size-4" />
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setConfirming(true)} className="text-destructive focus:text-destructive">
                <Trash2 className="mr-2 size-4" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="min-w-0">
        {comment.quote ? <CommentQuote quote={comment.quote} /> : null}
        {editing ? (
          <MarkdownEditor label="Edit comment" initial={comment.body} onSave={own!.onSave} onDone={() => setEditing(false)} />
        ) : (
          <GithubMarkdown>{comment.body}</GithubMarkdown>
        )}
      </div>
      {own ? (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete comment?</AlertDialogTitle>
              <AlertDialogDescription>This deletes the comment on GitHub. It can&apos;t be undone.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={busy}
                onClick={(event) => {
                  event.preventDefault();
                  void run(own.onDelete).then(() => setConfirming(false));
                }}
              >
                {busy ? "Deleting..." : "Delete"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </article>
  );
}
