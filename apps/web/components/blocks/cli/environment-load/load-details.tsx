import type { ReactNode } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { Skeleton } from "@/components/ui/skeleton";
import type { EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import { formatFileSize } from "@/lib/tasks/files";
import type { Load } from "./use-load";

type Totals = NonNullable<Load["totals"]>;
type Usage = Totals["environment"];
type Amount = NonNullable<Usage["memory"]>;
type Bottleneck = NonNullable<Totals["bottleneck"]>;

const LEVEL_LABELS = { calm: "Calm", busy: "Busy", overloaded: "Overloaded" } as const;
/** "Busy · 3 running": the live level beside a count read once. No level means "Not measured" only once a read came back. */
export function loadLabel(level: EnvironmentLoadLevel | undefined, running: number | undefined) {
  const state = level ? level !== "calm" && LEVEL_LABELS[level] : running !== undefined && "Not measured";
  return [state, running !== undefined && `${running} running`].filter(Boolean).join(" · ") || null;
}

const RESOURCE_LABELS: Record<Bottleneck["resource"], string> = { cpu: "CPU", memory: "Memory", io: "Disk speed", disk: "Disk space" };
const STALL_LABELS = { cpu: "CPU", memory: "memory", io: "disk" } as const;

const cores = (count: number) => `${parseFloat(count.toFixed(1))} ${count === 1 ? "core" : "cores"}`;
const percent = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;
const space = ({ used, total }: Amount) => `${formatFileSize(used)} of ${formatFileSize(total)} · ${percent(used, total)}`;
const threads = (running: number, queued: number) => `${running} running${queued > 0 ? `, ${queued} queued` : ""}`;

function hostName(totals: Totals) {
  return totals.hostKind === "docker-vm" ? "Docker VM" : "Host machine";
}

function bottleneckText({ place, resource }: Bottleneck, totals: Totals) {
  const where = { environment: "", host: ` on the ${hostName(totals).replace("Host", "host")}`, agents: " shared by all agents" }[place];
  return `${RESOURCE_LABELS[resource]}${where} is the bottleneck.`;
}

/** The share of recent time work waited, by resource; nothing when the kernel doesn't say or nothing waited. */
function stallText({ stalled }: Usage) {
  const waits = (["cpu", "memory", "io"] as const).flatMap((resource) => {
    const share = Math.round(stalled?.[resource] ?? 0);
    return share > 0 ? [`${STALL_LABELS[resource]}\u00a0${share}%`] : [];
  });
  return waits.length > 0 ? waits.join(", ") : null;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function UsageRows({ usage }: { usage: Usage }) {
  const waits = stallText(usage);
  return (
    <>
      {usage.cpu && <Row label="CPU">{percent(usage.cpu.used, usage.cpu.total)} of {cores(usage.cpu.total)}</Row>}
      {usage.memory && <Row label="Memory">{space(usage.memory)}</Row>}
      {usage.disk && <Row label="Disk">{space(usage.disk)}</Row>}
      {waits && <Row label="Time spent waiting">{waits}</Row>}
    </>
  );
}

function ProjectTable({ load }: { load: Load }) {
  const total = load.totals?.environment.cpu?.total;
  const { otherProjects, other } = load;
  const rows = [
    ...load.projects.map((project) => ({ key: project.projectId as string, ...project, running: project.running as number | undefined })),
    ...(otherProjects ? [{ key: "projects", name: `Other workspaces (${otherProjects.count})`, ...otherProjects }] : []),
    ...(other ? [{ key: "other", name: "Outside workspaces", ...other, running: undefined }] : []),
  ];
  if (rows.length === 0) return null;
  return (
    <table className="w-full table-fixed border-t border-border">
      <thead className="text-muted-foreground">
        <tr className="*:pt-2 *:pb-1 *:font-normal">
          <th scope="col" className="text-left">Workspace</th>
          <th scope="col" className="w-16 text-right">Memory</th>
          <th scope="col" className="w-12 text-right">CPU</th>
          <th scope="col" className="w-16 text-right">Running</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map((row) => (
          <tr key={row.key} className="align-top *:py-0.5">
            <th scope="row" className="pr-2 text-left font-normal break-words text-foreground">{row.name}</th>
            <td className="text-right">{row.memoryBytes === undefined ? "–" : formatFileSize(row.memoryBytes)}</td>
            <td className="text-right">{row.cpuCores === undefined || !total ? "–" : percent(row.cpuCores, total)}</td>
            <td className="text-right">{row.running ?? "–"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The raw numbers behind the dot. */
export function LoadDetails({ load }: { load: Load | "failed" | undefined }) {
  if (load === undefined) return <LoadDetailsLoading />;
  if (load === "failed") return <p className="text-xs text-muted-foreground">Couldn&apos;t read the load. Close this and open it again to retry.</p>;
  const { totals, level, sampledAt } = load;
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium text-foreground">Load{level && `: ${LEVEL_LABELS[level].toLowerCase()}`}</span>
        {sampledAt !== undefined && <span className="text-muted-foreground">{formatDistanceToNowStrict(sampledAt, { addSuffix: true })}</span>}
      </div>
      {totals?.bottleneck && <p className="text-foreground">{bottleneckText(totals.bottleneck, totals)}</p>}
      {!totals && <p className="text-muted-foreground">Not measured yet. A service that just started takes a minute; an older Convoy CLI needs an update.</p>}
      <dl className="space-y-1">
        <Row label="Threads">{threads(load.running, load.queued)}</Row>
        {totals && <UsageRows usage={totals.environment} />}
        {totals?.agents?.memory && <Row label="Agents' memory">{space(totals.agents.memory)}</Row>}
        {totals?.agents && stallText(totals.agents) && <Row label="Agents' time waiting">{stallText(totals.agents)}</Row>}
        {totals?.hostKind === "docker-vm" && !totals.host && <Row label="Measured on">Docker VM</Row>}
      </dl>
      {totals?.host && (
        <dl aria-label={hostName(totals)} className="space-y-1 border-t border-border pt-2">
          <div className="text-foreground" aria-hidden>{hostName(totals)}</div>
          <UsageRows usage={totals.host} />
        </dl>
      )}
      <ProjectTable load={load} />
    </div>
  );
}

/** The loaded shape: title, threads, CPU, memory and disk, then two project rows. */
function LoadDetailsLoading() {
  return (
    <div className="space-y-2" aria-label="Loading load" role="status">
      <div className="flex justify-between"><Skeleton className="h-4 w-16" /><Skeleton className="h-4 w-20" /></div>
      <div className="space-y-1">
        {["w-20", "w-24", "w-28", "w-28"].map((width, index) => (
          <div key={index} className="flex justify-between"><Skeleton className="h-4 w-14" /><Skeleton className={`h-4 ${width}`} /></div>
        ))}
      </div>
      <div className="space-y-1 border-t border-border pt-2">
        {[0, 1, 2].map((value) => <Skeleton key={value} className="h-4 w-full" />)}
      </div>
    </div>
  );
}
