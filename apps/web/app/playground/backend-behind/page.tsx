"use client";

import { useState, type ReactNode } from "react";
import { AlertCircle, ArrowLeft, Check, Copy, RefreshCw, ServerCog, WifiOff } from "lucide-react";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const STATES = ["checking", "behind", "unreachable", "check failed"] as const;
type ScreenState = (typeof STATES)[number];
const INSTALLS = ["docker", "vercel"] as const;
type Install = (typeof INSTALLS)[number];
const BACKENDS = ["older stop", "no marker"] as const;
type Backend = (typeof BACKENDS)[number];

/** Fixtures: the frontend's last manifest stop, and what an older backend reports. */
const APP_STOP = "upgrade-stop-2026-12-14";
const BACKEND_STOP: Record<Backend, string> = { "older stop": "upgrade-stop-2026-11-27", "no marker": "none" };
const CONVEX_URL = "https://convoy.example.com:3210";

function Toggle<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex rounded-md border border-border p-0.5">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => onChange(option)}
            className={cn("rounded px-2 py-0.5", option === value ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Copy needs a secure context; on plain-HTTP self-hosting the button is hidden and the text stays select-all. */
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

/** Read-only apart from copy. The version query is live, so the app loads by itself once the backend catches up. */
function BehindScreen({ install, backend }: { install: Install; backend: Backend }) {
  return (
    <ScreenCard
      icon={<ServerCog className="size-5" aria-hidden="true" />}
      title="The server needs an upgrade"
      footer={
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs text-muted-foreground">
          <dt>App</dt>
          <dd>{APP_STOP}</dd>
          <dt>Server</dt>
          <dd>{BACKEND_STOP[backend]}</dd>
        </dl>
      }
    >
      <p>This version of Convoy needs a newer backend than the one this server runs. Your data is unchanged.</p>
      {install === "docker" ? (
        <>
          <p>If you run this server, run this in its Convoy folder:</p>
          <Command>./start.sh</Command>
        </>
      ) : (
        <p>If you run this deployment, deploy the backend for this version.</p>
      )}
      <p>Otherwise, tell whoever runs it. This page opens Convoy by itself once the server is upgraded.</p>
    </ScreenCard>
  );
}

/** Still connecting after the timeout. Convex keeps retrying, so this clears itself too. */
function UnreachableScreen({ install }: { install: Install }) {
  return (
    <ScreenCard icon={<WifiOff className="size-5" aria-hidden="true" />} title="Can't reach the Convoy server">
      <p>
        The app has tried <span className="font-mono text-foreground">{CONVEX_URL}</span> for 15 seconds and keeps trying.
      </p>
      {install === "docker" ? (
        <>
          <p>If you run this server, check that the backend is up:</p>
          <Command>docker compose ps backend</Command>
        </>
      ) : null}
    </ScreenCard>
  );
}

/** The version query itself failed: not "behind", so it says so and offers a reload. */
function CheckFailedScreen() {
  return (
    <ScreenCard icon={<AlertCircle className="size-5" aria-hidden="true" />} title="Couldn't check the server version">
      <p>The server answered with an error, so Convoy didn&apos;t load. Try again in a moment.</p>
      <Button type="button" className="mt-2 w-full">
        <RefreshCw data-icon="inline-start" className="size-4" />
        Try again
      </Button>
      <p className="rounded-md bg-muted px-3 py-2 font-mono text-xs">[CONVEX Q(appVersion/core:get)] Server Error</p>
    </ScreenCard>
  );
}

function Screen({ state, install, backend }: { state: ScreenState; install: Install; backend: Backend }) {
  if (state === "checking") return <Spinner size="large" text="Loading…" />;
  if (state === "behind") return <BehindScreen install={install} backend={backend} />;
  if (state === "unreachable") return <UnreachableScreen install={install} />;
  return <CheckFailedScreen />;
}

const NOTES: Record<ScreenState, string> = {
  checking: "Today's app loading screen, unchanged. The version check runs before auth and app queries, inside this same spinner.",
  behind: "Server's upgradeStop is missing or earlier in the manifest than the app's last stop. Same screen for every visitor, signed in or not.",
  unreachable: "The check is still loading after 15 s. Shown instead of an endless spinner; it goes away when the socket connects.",
  "check failed": "The query threw. Kept apart from \"behind\" so a transient server error never tells the operator to upgrade.",
};

export default function BackendBehindPlayground() {
  const [state, setState] = useState<ScreenState>("behind");
  const [install, setInstall] = useState<Install>("docker");
  const [backend, setBackend] = useState<Backend>("older stop");

  return (
    <div className="flex min-h-screen flex-col gap-4 bg-muted/30 p-6 text-foreground">
      <header className="flex flex-col gap-3">
        <AppLink href={routeTarget("/playground")} className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-3.5" />
          Playground
        </AppLink>
        <div>
          <h1 className="text-lg font-semibold">Backend behind the app (OS-2999)</h1>
          <p className="text-sm text-muted-foreground">
            A new frontend reaches a backend that hasn&apos;t passed the frontend&apos;s last upgrade stop, for example after{" "}
            <code className="font-mono">docker compose up -d --build web</code>.
          </p>
        </div>
        <div className="flex flex-wrap gap-4">
          <Toggle label="State" value={state} options={STATES} onChange={setState} />
          <Toggle label="Install" value={install} options={INSTALLS} onChange={setInstall} />
          {state === "behind" ? <Toggle label="Server" value={backend} options={BACKENDS} onChange={setBackend} /> : null}
        </div>
        <p className="text-xs text-muted-foreground">{NOTES[state]}</p>
      </header>
      <div className="flex h-[640px] items-center justify-center rounded-lg border border-border bg-background px-4">
        <Screen state={state} install={install} backend={backend} />
      </div>
    </div>
  );
}
