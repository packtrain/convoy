import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { CommandLine } from "@/components/command-line";
import { InsetPanel } from "@/components/inset-panel";
import { StatusChip } from "@/components/status-chip";
import { agents } from "../../../web/components/custom/desktop-onboarding";
import { openUrl } from "@tauri-apps/plugin-opener";
import { desktopRequest, detectAgents, installAgent, type AgentKind, type AgentStatus } from "@/lib/backend";
import { AGENT_CATALOG, type AgentMeta } from "@/lib/agent-catalog";

type Login = Record<string, { login: "signed-in" | "signed-out" | "unknown" }>;
type RowPhase = "missing" | "unknown" | "installing" | "signin" | "failed" | "ready";

interface RowState {
  phase: RowPhase;
  version?: string | null;
  error?: string | null;
}

export function AgentsManager({ onReadyCountChange }: { onReadyCountChange?: (count: number) => void }) {
  const [rows, setRows] = useState<Record<AgentKind, RowState> | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  const applyDetection = useCallback((statuses: AgentStatus[], login: Login, previous: Record<AgentKind, RowState> | null) => {
    const next = {} as Record<AgentKind, RowState>;
    for (const meta of AGENT_CATALOG) {
      const status = statuses.find((entry) => entry.kind === meta.kind);
      const prior = previous?.[meta.kind];
      if (prior?.phase === "installing") next[meta.kind] = prior;
      else if (status?.installed) {
        const result = login[meta.kind]?.login;
        next[meta.kind] = {
          phase: result === "signed-in" ? "ready" : result === "signed-out" ? "signin" : "unknown",
          version: status.version,
        };
      } else {
        next[meta.kind] = prior?.phase === "failed" ? prior : { phase: "missing" };
      }
    }
    return next;
  }, []);

  const scan = useCallback(
    async (announce: boolean) => {
      setScanning(true);
      if (announce) setScanMessage("Scanning…");
      try {
        const [statuses, login] = await Promise.all([detectAgents(), desktopRequest<Login>({ op: "agents" }).catch(() => ({}))]);
        setRows((previous) => applyDetection(statuses, login, previous));
        if (announce) setScanMessage(null);
      } catch (error) {
        setScanMessage(error instanceof Error ? error.message : String(error));
      } finally {
        setScanning(false);
      }
    },
    [applyDetection]
  );

  useEffect(() => {
    void scan(false);
  }, [scan]);

  useEffect(() => {
    if (!rows) return;
    onReadyCountChange?.(Object.values(rows).filter((row) => row.phase === "ready").length);
  }, [rows, onReadyCountChange]);

  function setRow(kind: AgentKind, state: RowState) {
    setRows((previous) => (previous ? { ...previous, [kind]: state } : previous));
  }

  async function install(meta: AgentMeta) {
    setRow(meta.kind, { phase: "installing" });
    try {
      const result = await installAgent(meta.kind);
      if (result.ok) {
        setRow(meta.kind, { phase: "signin" });
      } else {
        setRow(meta.kind, { phase: "failed", error: result.error ?? "Install failed" });
      }
    } catch (error) {
      setRow(meta.kind, { phase: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }

  return (
    <div className="flex w-full flex-col">
      {!rows && scanning ? (
        <div className="flex items-center gap-2.5 text-[13px] text-muted-foreground">
          <Spinner /> Scanning for installed agents…
        </div>
      ) : (
        <div className="group-card divide-y">
          {rows &&
            AGENT_CATALOG.map((meta) => (
              <AgentRow
                key={meta.kind}
                meta={meta}
                row={rows[meta.kind]}
                onInstall={() => void install(meta)}
                onSignedIn={() => void scan(true)}
                scanning={scanning}
              />
            ))}
        </div>
      )}

      <div className="mt-4 flex items-center gap-3">
        <Button variant="quiet" size="sm" disabled={scanning} onClick={() => void scan(true)}>
          Check again
        </Button>
        <span className="text-[12.5px] text-muted-foreground">
          {scanMessage ?? (
            <>
              Agents must be installed <i>and</i> signed in before they can take work.
            </>
          )}
        </span>
      </div>
    </div>
  );
}

function AgentRow({
  meta,
  row,
  onInstall,
  scanning,
  onSignedIn,
}: {
  meta: AgentMeta;
  row: RowState;
  onInstall: () => void;
  scanning: boolean;
  onSignedIn: () => void;
}) {
  const agent = agents.find((a) => a.kind === meta.kind);
  return (
    <div>
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card text-[11.5px] font-bold text-muted-foreground">
          {agent ? <agent.icon width={24} height={24} /> : meta.initials}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">{meta.title}</div>
          <div className="text-xs text-muted-foreground">
            {row.version ? row.version : row.phase === "missing" ? "Not installed" : null}
          </div>
        </div>
        {agent && (
          <Button size="sm" variant="ghost" onClick={() => void openUrl(agent.guide)}>
            Setup guide
          </Button>
        )}
        {row.phase === "unknown" ? (
          <StatusChip tone="muted" label="Sign-in unknown" />
        ) : row.phase === "ready" ? (
          <StatusChip tone="success" label="Ready" />
        ) : row.phase === "signin" ? (
          <StatusChip tone="warning" label="Sign-in required" />
        ) : row.phase === "installing" ? (
          <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
            <Spinner className="size-3" /> Installing…
          </span>
        ) : (
          <Button variant="quiet" size="sm" disabled={scanning} onClick={onInstall}>
            {row.phase === "failed" ? "Retry" : "Install"}
          </Button>
        )}
      </div>

      {row.phase === "signin" || row.phase === "unknown" ? (
        <InsetPanel className={PANEL_INSET + " gap-3 rounded-xl bg-muted/50 p-4"}>
          <div className="flex items-center gap-2 text-[13px] font-semibold">
            <Terminal className="size-4 text-muted-foreground" />
            Sign in to {meta.title}
          </div>
          <p className="-mt-2 text-[13px] text-muted-foreground">{meta.loginHint}</p>
          <div className="flex flex-wrap items-center gap-3">
            <CommandLine command={meta.loginCommand} className="min-w-0 flex-auto bg-background px-3 text-[13px] text-foreground" />
            <Button variant="outline" className="h-9 gap-2 border-border-strong bg-card dark:bg-card" size="sm" disabled={scanning} onClick={onSignedIn}>
              <RefreshCw className={scanning ? "size-3.5 animate-spin" : "size-3.5"} />
              Check sign-in
            </Button>
          </div>
        </InsetPanel>
      ) : null}

      {row.phase === "failed" ? (
        <InsetPanel className={PANEL_INSET}>
          <div className="text-[12.5px] font-semibold text-destructive">Automatic install failed</div>
          {row.error ? (
            <div className="max-h-16 overflow-y-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
              {row.error}
            </div>
          ) : null}
          <div className="text-[12.5px] text-muted-foreground">Do it manually:</div>
          <CommandLine command={meta.installCommand} />
          <ol className="list-decimal space-y-1 pl-4.5 text-[12.5px] text-muted-foreground">
            <li>
              Open <span className="font-medium text-foreground">Terminal</span> and paste the command above.
            </li>
            <li>
              When it finishes, sign in: <span className="font-mono text-foreground/80">{meta.loginCommand}</span>
            </li>
            <li>
              Come back and hit <span className="font-medium text-foreground">Check again</span>.
            </li>
          </ol>
        </InsetPanel>
      ) : null}
    </div>
  );
}

/** Aligns the detail panel under the row's text column (past the initials tile). */
const PANEL_INSET = "mx-4 mb-3 ml-[60px]";
