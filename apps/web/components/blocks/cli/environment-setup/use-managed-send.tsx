"use client";

import { useEffect, useEffectEvent, useImperativeHandle, useState, type RefObject } from "react";
import { toast } from "sonner";
import type { Id } from "@/convex/_generated/dataModel";
import { setupStatus, type EnvironmentSetup, type OfferedEnvironment } from "./use-environment-setup";

/** The composer's side of a held message: it asks `hold` before each send, and `send` sends once the computer is ready. */
export type ManagedSend = {
  ref: RefObject<{ hold: () => boolean; drop: () => void } | null>;
  /** Absent while an attachment is still uploading. */
  send: (() => void) | undefined;
  /** The draft and its attachments; a message held for others is dropped. Text edits call `drop`. */
  scope: string;
};

/**
 * A computer connected by Convoy Desktop, as the composer's working directory before its project folder exists: the
 * trigger's text, and a message held until it is ready. Spec: docs/specs/cli-user-environments.md#managed-setup
 */
export function useManagedSend(
  setup: EnvironmentSetup,
  { selected, composer, returnFocus, onSend }: {
    /** The selected working directory's environment; null when no directory is selected. */
    selected: { environmentId?: Id<"environments"> } | null;
    composer: ManagedSend | undefined;
    returnFocus: () => HTMLElement | null | undefined;
    /** Send goes ahead, with no computer to wait for. */
    onSend: () => void;
  },
) {
  const [held, setHeld] = useState<{ environmentId: Id<"environments">; scope: string } | null>(null);
  const scope = composer?.scope ?? "";
  if (held && held.scope !== scope) setHeld(null);

  const managed = setup.environments.filter((environment) => environment.managed);
  // A setup submitted here decides, managed or not; otherwise a computer is suggested while nothing is selected.
  const target = setup.awaiting ? managed.find((environment) => environment._id === setup.awaiting)
    : (selected ? undefined : managed.find((environment) => environment.request) ?? managed.find((environment) => environment.isOnline) ?? managed[0]);
  const keep = (environmentId: Id<"environments">) => setHeld({ environmentId, scope });

  useImperativeHandle(composer?.ref, () => ({
    hold: () => {
      if (!target) {
        setHeld(null);
        onSend();
        return false;
      }
      if (target.request?.status === "pending") {
        setup.waitFor(target._id);
        keep(target._id);
      } else setup.startSetup(target, returnFocus, () => keep(target._id));
      return true;
    },
    drop: () => setHeld(null),
  }));

  // `send` comes back through `hold`, which finds the computer set up and drops the hold, so it sends once.
  const ready = held !== null && selected?.environmentId === held.environmentId;
  const send = composer?.send;
  useEffect(() => {
    if (ready) send?.();
  }, [ready, send]);

  // The awaited setup ended. Still offered: it failed or was canceled, so nothing is sent.
  const { awaiting } = setup;
  const [awaited, setAwaited] = useState(awaiting);
  const [failed, setFailed] = useState<{ environment: OfferedEnvironment; hadMessage: boolean } | null>(null);
  if (awaited !== awaiting) {
    setAwaited(awaiting);
    const ended = managed.find((environment) => environment._id === awaited);
    if (ended) setHeld(null);
    setFailed(ended?.request?.status === "failed" ? { environment: ended, hadMessage: held !== null } : null);
  }
  const reportFailure = useEffectEvent(({ environment, hadMessage }: NonNullable<typeof failed>) => {
    toast.error(`Setup failed on ${environment.name}`, {
      description: `${environment.request?.error ?? ""}${hadMessage ? " Your message was not sent." : ""}`.trim() || undefined,
      action: { label: "Retry", onClick: () => setup.startSetup(environment, returnFocus, hadMessage ? () => keep(environment._id) : undefined) },
    });
  });
  useEffect(() => {
    if (failed) reportFailure(failed);
  }, [failed]);

  const status = target && setupStatus(target);
  return {
    /** What the trigger reads instead of the working directory. */
    trigger: target ? {
      online: target.isOnline,
      status,
      text: !status ? `Set up ${target.name}`
        : status.failed ? `Setup failed on ${target.name}`
        : held ? `Sends when ${target.name} is ${target.isOnline ? "ready" : "online"}`
        : target.isOnline ? `Setting up ${target.name}…` : status.text,
    } : null,
    /** The user picked another directory: the awaited computer no longer takes the composer over. */
    release: () => {
      setHeld(null);
      if (target && target._id === setup.awaiting) setup.settle();
    },
  };
}
