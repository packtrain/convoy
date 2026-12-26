"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQuery_experimental as useQuery } from "convex/react";
import { AlertCircle, Check, Copy, RefreshCw, ServerCog, WifiOff } from "lucide-react";
import { api } from "@/convex/_generated/api";
import manifest from "@/convex/upgradeStops.json";
import { Centered } from "@/components/custom/centered";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";

const APP_STOP = manifest.at(-1)?.id;
const UNREACHABLE_AFTER_MS = 15_000;
const PASSED_STOP_STORAGE_KEY = "convoy:backend-upgrade-stop-passed:v1";
const isDocker = () => process.env.NEXT_PUBLIC_CONVOY_INSTALL === "docker";

function getPassedStopCacheValue(appStop: string | undefined, convexUrl: string | undefined): string | null {
  if (!appStop || !convexUrl) return null;
  return `${appStop}\0${convexUrl}`;
}

function readPassedStopCache(appStop: string | undefined, convexUrl: string | undefined): boolean {
  const expected = getPassedStopCacheValue(appStop, convexUrl);
  if (!expected || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(PASSED_STOP_STORAGE_KEY) === expected;
  } catch {
    return false;
  }
}

function writePassedStopCache(appStop: string | undefined, convexUrl: string | undefined): void {
  const value = getPassedStopCacheValue(appStop, convexUrl);
  if (!value || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PASSED_STOP_STORAGE_KEY, value);
  } catch {
    // Ignore storage quota / private-mode errors.
  }
}

/** Behind when the server has no stop or an earlier one than this build's last; a stop this build doesn't list is newer. */
function isBehind(serverStop: string | undefined) {
  if (!APP_STOP) return false;
  if (!serverStop) return true;
  const at = manifest.findIndex((stop) => stop.id === serverStop);
  return at >= 0 && at < manifest.length - 1;
}

/** Holds the app until the backend has passed this build's last upgrade stop (docs/specs/automatic-migrations.md#the-web-app). */
export function BackendVersionGate({ children }: { children: ReactNode }) {
  // Neither `convex dev` nor a preview deploy sets the marker.
  const unmarked = process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_VERCEL_ENV === "preview";
  return unmarked ? children : <Gate>{children}</Gate>;
}

function Gate({ children }: { children: ReactNode }) {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const [passed, setPassed] = useState(() => readPassedStopCache(APP_STOP, convexUrl));
  const [timedOut, setTimedOut] = useState(false);
  // Live while held, so the app opens by itself once the marker catches up; dropped once open.
  const version = useQuery({ query: api.appVersion.core.get, args: passed ? "skip" : {} });
  useEffect(() => {
    if (passed) return;
    const id = setTimeout(() => setTimedOut(true), UNREACHABLE_AFTER_MS);
    return () => clearTimeout(id);
  }, [passed]);

  // Once open, a later error or re-check never unmounts the app.
  const ok = !passed && version.status === "success" && !isBehind(version.data.upgradeStop);
  if (ok && !passed) setPassed(true);
  useEffect(() => {
    if (passed) {
      writePassedStopCache(APP_STOP, convexUrl);
    }
  }, [convexUrl, passed]);
  if (passed || ok) return children;

  let screen: ReactNode;
  if (version.status === "success") screen = <BehindScreen serverStop={version.data.upgradeStop} />;
  else if (version.status === "error") screen = <CheckFailedScreen message={version.error.message} />;
  else if (timedOut) screen = <UnreachableScreen />;
  else screen = <Spinner size="large" text="Loading…" />;
  return (
    <Centered variant="screen" className="px-4">
      {screen}
    </Centered>
  );
}

/** Copy needs a secure context; on plain HTTP the button is hidden and the text stays select-all. */
function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const canCopy = typeof navigator !== "undefined" && !!navigator.clipboard;
  return (
    <div className="flex items-center gap-1 rounded-md border border-border bg-muted py-1 pr-1 pl-3">
      <code className="flex-1 select-all py-1 font-mono text-sm text-foreground">{children}</code>
      {canCopy ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={copied ? "Copied" : `Copy ${children}`}
          onClick={async () => {
            // A denied write leaves the icon unchanged; the text is still select-all.
            const ok = await navigator.clipboard.writeText(children).then(() => true, () => false);
            if (!ok) return;
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
        </Button>
      ) : null}
    </div>
  );
}

function ScreenCard({ icon, title, children, footer }: { icon: ReactNode; title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="w-full max-w-md rounded-lg border border-border bg-card p-6 shadow-sm">
      <div className="mb-5 flex size-11 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">{icon}</div>
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <div className="mt-2 flex flex-col gap-3 text-sm leading-6 text-muted-foreground">{children}</div>
      {footer ? <div className="mt-5 border-t border-border pt-4">{footer}</div> : null}
    </section>
  );
}

function BehindScreen({ serverStop }: { serverStop: string | undefined }) {
  return (
    <ScreenCard
      icon={<ServerCog className="size-5" aria-hidden="true" />}
      title="The server needs an upgrade"
      footer={
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs text-muted-foreground">
          <dt>App</dt>
          <dd>{APP_STOP}</dd>
          <dt>Server</dt>
          <dd>{serverStop ?? "none"}</dd>
        </dl>
      }
    >
      <p>This version of Convoy needs a newer backend than the one this server runs. Your data is unchanged.</p>
      {isDocker() ? (
        <>
          <p>If you run this server, run this in the <code className="whitespace-nowrap font-mono text-foreground">self-hosted</code> folder of its Convoy checkout:</p>
          <Command>./start.sh</Command>
        </>
      ) : (
        <p>If you run this deployment, deploy the backend for this version.</p>
      )}
      <p>Otherwise, tell whoever runs it. This page opens Convoy by itself once the server is upgraded.</p>
    </ScreenCard>
  );
}

/** Convex keeps retrying, so this clears itself once the socket connects. */
function UnreachableScreen() {
  return (
    <ScreenCard icon={<WifiOff className="size-5" aria-hidden="true" />} title="Can't reach the Convoy server">
      <p>
        The app has tried <span className="font-mono text-foreground">{process.env.NEXT_PUBLIC_CONVEX_URL}</span> for 15 seconds and keeps trying.
      </p>
      {isDocker() ? (
        <>
          <p>If you run this server, check that the backend is up, from the <code className="whitespace-nowrap font-mono text-foreground">self-hosted</code> folder of its Convoy checkout:</p>
          <Command>docker compose ps backend</Command>
        </>
      ) : null}
    </ScreenCard>
  );
}

/** Kept apart from "behind", so a transient server error never tells anyone to upgrade. */
function CheckFailedScreen({ message }: { message: string }) {
  return (
    <ScreenCard icon={<AlertCircle className="size-5" aria-hidden="true" />} title="Couldn't check the server version">
      <p>The server answered with an error, so Convoy didn&apos;t load. Try again in a moment.</p>
      <Button type="button" className="mt-2 w-full" onClick={() => window.location.reload()}>
        <RefreshCw data-icon="inline-start" className="size-4" />
        Try again
      </Button>
      <p className="rounded-md bg-muted px-3 py-2 font-mono text-xs break-words">{message}</p>
    </ScreenCard>
  );
}
