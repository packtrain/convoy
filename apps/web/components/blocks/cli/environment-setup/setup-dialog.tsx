"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { useConvex, useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { errors } from "@/convex/cli/errors";
import type { Id } from "@/convex/_generated/dataModel";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronRight, CircleHelp } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActionButton } from "@/components/custom/action-button";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute } from "@/lib/navigation";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { usePicker } from "@/hooks/ui/use-picker";
import { isManagedSetup, type OfferedEnvironment } from "./use-environment-setup";

type SetupDialogProps = {
  projectId: Id<"projects"> | undefined;
  projectName: string;
  /** Links the private-repository hint to the project's GitHub integration. */
  projectAlias?: string;
  environment: OfferedEnvironment | null;
  onClose: () => void;
  onSubmitted: (environmentId: Id<"environments">) => void;
  /** Where focus goes when the popup closes; the menu that opened it is gone by then. */
  returnFocus?: () => HTMLElement | null | undefined;
};

type Field = "folder" | "profileKey" | "cloneUrl";
// Validation errors the server returns for one field show under it.
const CLONE_URL_MISSING = "Enter the repository's URL, like https://github.com/acme/app.git.";
const FIELD_ERRORS: Record<string, Field> = {
  [errors.SETUP_FOLDER_INVALID]: "folder",
  [errors.SETUP_CLONE_URL_INVALID]: "cloneUrl",
  [errors.SETUP_PROFILE_KEY_INVALID]: "profileKey",
  [errors.SETUP_PROFILE_KEY_TAKEN]: "profileKey",
};

function restoreFocus(event: Event, returnFocus: SetupDialogProps["returnFocus"]) {
  const target = returnFocus?.();
  if (!target?.isConnected) return;
  event.preventDefault();
  target.focus();
}

/** A request's state, live, with Cancel, or Retry and Discard once it failed. */
export function SetupStatusDialog({ title, status, returnFocus, onClose, onRetry, onDiscard }: Pick<SetupDialogProps, "returnFocus" | "onClose"> & {
  title: string;
  status: { failed: boolean; text: string };
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const { Root, Content, Title, Description } = usePicker();
  return (
    <Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Content className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto px-4 pb-4 [overflow-wrap:anywhere]" onCloseAutoFocus={(event) => restoreFocus(event, returnFocus)}>
        <DialogHeader>
          <Title className="pr-6 leading-snug">{title}</Title>
          <Description className={cn(status.failed && "text-destructive")} aria-live="polite">
            {status.failed ? "Setup failed" : status.text}
          </Description>
          {status.failed && status.text !== "Setup failed" && (
            <p className="max-h-40 overflow-y-auto text-sm whitespace-pre-wrap text-muted-foreground">{status.text}</p>
          )}
        </DialogHeader>
        <DialogFooter className="flex-row justify-end max-md:rounded-none max-md:pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button variant="outline" onClick={() => { onDiscard(); onClose(); }}>{status.failed ? "Discard" : "Cancel"}</Button>
          {status.failed && <Button onClick={onRetry}>Retry</Button>}
        </DialogFooter>
      </Content>
    </Root>
  );
}

/**
 * Set up popup: the source, the project folder (not in isolated mode), and the profile key under Advanced. On a computer
 * Convoy Desktop connected, the folder alone, with the rest under Advanced.
 */
export function SetupDialog({ projectId, projectName, projectAlias, environment, onClose, onSubmitted, returnFocus }: SetupDialogProps) {
  return (
    <Dialog open={environment !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        // A short viewport scrolls the popup instead of pushing its title and buttons off screen.
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        // Shared: the title says it all and the folder explains itself on demand. The other two have a description line.
        {...(environment?.mode !== "isolated" && !environment?.managed && { "aria-describedby": undefined })}
        onCloseAutoFocus={(event) => restoreFocus(event, returnFocus)}
      >
        {/* Keyed, so each environment's form starts fresh and drops a closed one's pending defaults. */}
        {environment && projectId && (
          <SetupForm key={environment._id} projectId={projectId} projectName={projectName} projectAlias={projectAlias} environment={environment} onClose={onClose} onSubmitted={onSubmitted} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Why the last attempt failed, with Discard next to the error it clears. */
function LastAttempt({ request, onDiscarded }: { request: OfferedEnvironment["request"]; onDiscarded: () => void }) {
  const remove = useMutation(api.cli.setupRequests.remove);
  if (!request?.error) return null;
  return (
    <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      {/* Tied to the last attempt: after a source switch it can name a field no longer shown. */}
      <p className="break-words">Last attempt: {request.error}</p>
      <Button type="button" size="sm" variant="outline" className="ml-auto flex cursor-pointer"
        onClick={() => remove({ requestId: request._id }).then(onDiscarded, (error: unknown) => showConvexErrorToast(error, "Failed to dismiss"))}>
        Discard setup
      </Button>
    </div>
  );
}

/** False once the form closed: a request still on its way then selects, holds and closes nothing. */
function useIsOpen() {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  return open;
}

/** Defaults are read once on open; Retry reuses the failed request's values. */
function SetupForm({ projectId, projectName, projectAlias, environment, onClose, onSubmitted }: SetupDialogProps & { projectId: Id<"projects">; environment: OfferedEnvironment }) {
  const convex = useConvex();
  const create = useMutation(api.cli.setupRequests.create);
  const createManaged = useMutation(api.cli.setupRequests.createManaged);
  const isOpen = useIsOpen();
  const { request, managed = false } = environment;
  // A managed request holds no folder or key to reuse, so its Retry starts from the defaults.
  const previous = isManagedSetup(environment) ? null : request;
  // Isolated: the profile key names the folder under the launcher's workspace root.
  const isolated = environment.mode === "isolated";
  const folderRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const choseClone = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const organizationSlug = useOptionalCurrentOrgProject()?.organizationSlug;
  // Once the user acts anywhere in the popup (Close included), late defaults leave focus alone.
  const touched = useRef(false);
  useEffect(() => {
    const dialog = formRef.current?.closest<HTMLElement>("[role=dialog]");
    if (!dialog) return;
    const touch = () => { touched.current = true; };
    dialog.addEventListener("pointerdown", touch, true);
    dialog.addEventListener("keydown", touch, true);
    return () => {
      dialog.removeEventListener("pointerdown", touch, true);
      dialog.removeEventListener("keydown", touch, true);
    };
  }, []);
  const [fieldError, setFieldError] = useState<{ field: Field; message: string } | null>(null);
  const [folder, setFolder] = useState(previous?.folder ?? "");
  const [profileKey, setProfileKey] = useState(previous?.profileKey ?? "");
  const [clone, setClone] = useState(previous?.cloneUrl !== undefined);
  const [cloneUrl, setCloneUrl] = useState(previous?.cloneUrl ?? "");
  const [loading, setLoading] = useState(!previous);
  const [saving, setSaving] = useState(false);
  // Retry shows every value it reuses.
  const [advanced, setAdvanced] = useState(previous !== null);
  // The folder a managed computer picks itself. Left as it is, the request names no folder, so a mapping saved there wins.
  const [suggested, setSuggested] = useState<string>();
  const custom = !managed || clone || folder.trim() !== suggested;

  useEffect(() => {
    if (previous) return;
    let active = true;
    // Immutable for this popup: a one-shot read, not a subscription.
    convex.query(api.cli.setupRequests.defaults, { environmentId: environment._id, projectId }).then(
      (defaults) => {
        if (!active) return;
        setFolder((value) => value || (defaults.folder ?? ""));
        setSuggested(defaults.folder);
        setProfileKey((value) => value || defaults.profileKey);
        setCloneUrl((value) => value || defaults.cloneUrl || "");
      },
      (error: unknown) => { if (active) showConvexErrorToast(error, "Failed to load defaults"); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // Once per opened environment; the form is keyed by it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Isolated has no field to fill and a managed computer's needs no change, so accepting the defaults is one Enter.
  // No scroll: a short popup keeps its title in view.
  const focusSubmit = () => formRef.current?.querySelector<HTMLButtonElement>("button[type=submit]")?.focus({ preventScroll: true });
  // On Retry, before the dialog's own first focus; Discard would take it.
  const oneEnter = isolated || managed;
  useEffect(() => { if (oneEnter && !loading) focusSubmit(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The fields were disabled while loading, so the dialog's first focus fell on Cancel.
  const [focusAfterLoad] = useState(loading);
  useEffect(() => {
    if (!focusAfterLoad || loading || touched.current) return;
    if (oneEnter) focusSubmit();
    else folderRef.current?.focus();
  }, [focusAfterLoad, loading, oneEnter]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (clone && !cloneUrl.trim()) {
      if (managed) setAdvanced(true);
      setFieldError({ field: "cloneUrl", message: CLONE_URL_MISSING });
      return;
    }
    setSaving(true);
    setFieldError(null);
    try {
      if (custom) {
        await create({ environmentId: environment._id, projectId, profileKey, ...(!isolated && { folder }), ...(clone && { cloneUrl }) });
        toast.success(`Setting up ${environment.name}`);
      } else await createManaged({ environmentId: environment._id, projectId });
      if (!isOpen.current) return;
      onSubmitted(environment._id);
      onClose();
    } catch (error) {
      const text = getErrorMessage(error, "Failed to set up");
      const field = FIELD_ERRORS[text];
      if (!field) {
        showConvexErrorToast(error, "Failed to set up");
        return;
      }
      if (field === "profileKey" || (managed && field === "cloneUrl")) setAdvanced(true);
      setFieldError({ field, message: text });
    } finally {
      setSaving(false);
    }
  };

  // After the render that shows the field: a key error opens Advanced first.
  useEffect(() => {
    if (fieldError) ({ folder: folderRef, profileKey: keyRef, cloneUrl: urlRef })[fieldError.field].current?.focus();
  }, [fieldError]);

  const source = (
    <>
      <div>
        <Label htmlFor="environment-setup-source">Source</Label>
        <Select value={clone ? "clone" : "empty"} onValueChange={(value) => {
          setClone(value === "clone");
          choseClone.current = value === "clone";
          if (fieldError?.field === "cloneUrl") setFieldError(null);
        }}>
          <SelectTrigger id="environment-setup-source" className="mt-2 w-full cursor-pointer">
            <SelectValue />
          </SelectTrigger>
          {/* Choosing Clone moves on to its URL instead of back to the dropdown. */}
          <SelectContent onCloseAutoFocus={(event) => {
            if (!choseClone.current) return;
            choseClone.current = false;
            event.preventDefault();
            urlRef.current?.focus();
          }}>
            <SelectItem value="empty">Empty folder</SelectItem>
            <SelectItem value="clone">Clone from URL</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {clone && (
        <SetupField
          id="environment-setup-url"
          label="Repository URL"
          inputRef={urlRef}
          value={cloneUrl}
          onChange={(value) => { setCloneUrl(value); if (fieldError?.field === "cloneUrl") setFieldError(null); }}
          maxLength={2048}
          // Retry: the repository name at the end is what a failed clone asks to check.
          scrollToEnd={previous?.cloneUrl !== undefined}
          loading={loading}
          placeholder="https://github.com/acme/app.git"
          // Isolated has no git login: the backend mints a token only for a connected repository.
          hint={isolated ? <>A private GitHub repository clones only when it is connected to this project in {organizationSlug && projectAlias
            ? <AppLink href={appRoute.projectGithubIntegration(organizationSlug, projectAlias)} target="_blank" className="underline underline-offset-2 hover:text-foreground">Integrations settings</AppLink>
            : "Integrations settings"}.</> : undefined}
          error={fieldError?.field === "cloneUrl" ? fieldError.message : undefined}
        />
      )}
    </>
  );

  return (
    <form ref={formRef} onSubmit={submit}>
      {/* Clear of the close button; a long title wraps. */}
      <DialogHeader>
        <DialogTitle className="pr-6 leading-snug">{request ? `Retry setup on ${environment.name}` : `Set up ${projectName} on ${environment.name}`}</DialogTitle>
        {isolated && <DialogDescription>Convoy {clone ? "clones the repository into a new" : "creates an empty"} folder for this project in the workspace on {environment.name}.</DialogDescription>}
        {managed && <DialogDescription>Threads in this project work in this folder. They can also reach other files your account on {environment.name} can open.</DialogDescription>}
      </DialogHeader>
      <div className="space-y-4 py-4">
        <LastAttempt request={request} onDiscarded={onClose} />
        {!managed && source}
        {!isolated && <SetupField
          id="environment-setup-folder"
          label="Project folder"
          help={`The folder on ${environment.name} where this project's threads run. ${clone ? "Convoy clones the repository into it, so it must be missing or empty."
            : custom ? "If it already exists, Convoy uses it as it is."
            : "If you already chose one there for this project, Convoy keeps using it. If this name is taken, Convoy adds a number to it."}`}
          hint={managed && !clone && !loading ? (custom ? "Convoy creates this folder if it doesn't exist." : "Convoy creates this folder for you. Edit the path to use another one.") : undefined}
          inputRef={folderRef}
          autoFocus={!managed}
          value={folder}
          onChange={(value) => { setFolder(value); if (fieldError?.field === "folder") setFieldError(null); }}
          maxLength={1024}
          loading={loading}
          error={fieldError?.field === "folder" ? fieldError.message : undefined}
        />}
        <Collapsible open={advanced} onOpenChange={setAdvanced}>
          <CollapsibleTrigger className="flex cursor-pointer items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ChevronRight className={cn("size-3.5 transition-transform", advanced && "rotate-90")} />
            Advanced
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 pt-3">
            {managed && source}
            {custom && <SetupField
              id="environment-setup-key"
              label="Profile key"
              hint={<>{isolated ? "Names this setup and its folder in the workspace. CLI commands use it, like" : "Names this setup in CLI commands, like"} <code className="inline-block max-w-full break-all font-mono">convoy connect --profile {(fieldError?.field !== "profileKey" && profileKey) || "<key>"}</code>.</>}
              inputRef={keyRef}
              value={profileKey}
              onChange={(value) => { setProfileKey(value); if (fieldError?.field === "profileKey") setFieldError(null); }}
              maxLength={80}
              loading={loading}
              error={fieldError?.field === "profileKey" ? fieldError.message : undefined}
            />}
          </CollapsibleContent>
        </Collapsible>
        {managed && !environment.isOnline && <p className="text-muted-foreground">{environment.name} is offline. Setup starts when it is back online.</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <ActionButton busy={saving} disabled={loading || (!isolated && !folder.trim()) || !profileKey.trim()}>{request ? "Retry" : "Set up"}</ActionButton>
      </DialogFooter>
    </form>
  );
}

function SetupField({ id, label, hint, help, inputRef, autoFocus, scrollToEnd, value, onChange, maxLength, loading, placeholder, error }: {
  id: string;
  label: string;
  hint?: ReactNode;
  /** Behind a (?) next to the label. */
  help?: string;
  inputRef: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  scrollToEnd?: boolean;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  loading: boolean;
  placeholder?: string;
  error?: string;
}) {
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  useEffect(() => {
    const input = inputRef.current;
    if (scrollToEnd && input) input.scrollLeft = input.scrollWidth;
    // On mount only: later the user's caret decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div>
      <span className="flex items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {help && (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={`About the ${label.toLowerCase()}`} className="size-5 cursor-pointer text-muted-foreground">
                <CircleHelp className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 text-xs text-muted-foreground">{help}</PopoverContent>
          </Popover>
        )}
      </span>
      <Input
        ref={inputRef}
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-2 font-mono"
        maxLength={maxLength}
        disabled={loading}
        autoFocus={autoFocus}
        placeholder={loading ? "Loading…" : placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {error && <p id={`${id}-error`} className="mt-1.5 text-xs text-destructive">{error}</p>}
      {hint && <p id={`${id}-hint`} className="mt-1.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
