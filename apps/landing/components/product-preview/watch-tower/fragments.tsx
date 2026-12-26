import type { CSSProperties } from "react";
import { Bug, Check, Circle, CircleAlert, GitBranch, Layers, Layers3, ListFilter, LoaderCircle, Sparkles, SquareCheckBig, X } from "lucide-react";
import { Terminal, type Shell } from "../project-organization/fragments";
import { PreviewComposer } from "../preview-composer";
import { RuntimeIcon } from "../runtime-icons";
import { hero, members, mine, mineSections, models, question, tasks, team, teamSections, type Bucket, type Row } from "./fixtures";
import wt from "./watch-tower-preview.module.css";
import styles from "./fragments.module.css";

// Crops for the Watch Tower feature page. Rows: watch-tower/{thread-list,thread-meta,thread-status}.tsx; cards: thread-card.tsx.
// Northstar seen by Alex Morgan: Alex's rows carry branch, task and diff, a teammate's carry the owner's name.
const taskIcons = { bug: Bug, task: SquareCheckBig, epic: Layers3, feature: Sparkles };
const taskColors = { bug: "#ef4444", task: "#64748b", epic: "#8b5cf6", feature: "#22c55e" };
const words: Record<Bucket, string> = { running: "Working", waiting_input: "Waiting", failed: "Failed", needs_review: "Needs review", done: "Done" };
const order: Bucket[] = ["running", "waiting_input", "failed", "needs_review", "done"];
type Titles = Record<Bucket, readonly [string, string]>;

const Glyph = ({ bucket }: { bucket: Bucket }) => {
  const Icon = bucket === "running" ? LoaderCircle : bucket === "failed" ? CircleAlert : bucket === "done" ? Check : Circle;
  return <Icon className={wt[bucket]} />;
};
/** WatchTowerThreadIcon: a group's icon never implies one runtime. */
const Icon = ({ row }: { row: Row }) => row.group ? <Layers aria-label="Thread group" /> : <RuntimeIcon runtime={row.cli} />;
const Box = ({ checked }: { checked: boolean }) => <span className={styles.box} data-checked={checked || undefined}>{checked && <Check />}</span>;

function TaskChip({ task }: { task: NonNullable<Row["task"]> }) {
  const Icon = taskIcons[task.type];
  return <span className={wt.taskRef}><Icon style={{ color: taskColors[task.type] }} /><b className={styles.ref}>{task.id}</b>{task.name && <span className={styles.taskName}>{task.name}</span>}</span>;
}

function ListRow({ row, bucket, selected }: { row: Row; bucket: Bucket; selected?: boolean }) {
  return <div className={`${wt.row} ${selected ? styles.selected : ""}`}>
    <span className={wt.identity}>
      {selected ? <Box checked /> : <Icon row={row} />}
      <span className={wt.text}>
        <strong className={styles.title}>{row.unread && <i className={styles.unread} />}<span>{row.title}</span></strong>
        <span className={wt.meta}>
          <span data-project>Northstar</span>
          {row.owner && <span>{row.owner}</span>}
          {row.group && <span>{row.group} threads</span>}
          {row.branch && <><span className={row.task ? undefined : styles.lastDot}>·</span><span className={wt.branch} style={{ flexShrink: 0 }}><GitBranch />{row.branch}</span></>}
          {row.task && <><span>·</span><span className={styles.chip} style={{ flexShrink: 1 }}><TaskChip task={row.task} /></span></>}
        </span>
      </span>
    </span>
    <span className={wt.status}><Glyph bucket={bucket} />{words[bucket]}</span>
    {row.added === undefined ? <span className={styles.unset}>—</span> : <span className={wt.changes}><span>+{row.added}</span><span>−{row.removed}</span></span>}
    <span className={wt.age}>{row.age}</span>
  </div>;
}

function Section({ bucket, rows, titles, actions }: { bucket: Bucket; rows: Row[]; titles: Titles; actions?: React.ReactNode }) {
  return <section className={wt.section} data-bucket={bucket}>
    <header>
      <h3>{titles[bucket][0]}</h3><span>{titles[bucket][1]}</span>{actions}
    </header>
    <div className={wt.table}>
      <div className={wt.tableHeader}><span>Thread</span><span>Status</span><span>Changes</span><span>Updated</span></div>
      {rows.map(row => <ListRow key={row.title} row={row} bucket={bucket} selected={!!actions} />)}
    </div>
  </section>;
}

const Sections = ({ board, titles }: { board: Partial<Record<Bucket, Row[]>>; titles: Titles }) => <>
  {order.filter(bucket => board[bucket]?.length).map(bucket => <Section key={bucket} bucket={bucket} rows={board[bucket]!} titles={titles} />)}
</>;
const Settings = () => <span className={styles.settingsButton}><ListFilter /></span>;

// Hero: three teammates' threads, one in each of Running, Waiting for input and Needs review.
export const TeamRows = () => <div className={`${styles.fragment} ${styles.panel} ${styles.hero}`}><div className={wt.list}><Sections board={hero} titles={teamSections} /></div></div>;

// Stage: Northstar's Watch Tower on All threads (watch-tower-page.tsx, list layout), from the blocked sections down.
export const TeamStage = () => <div className={`${wt.preview} ${styles.still}`}>
  <div className={wt.pageHeader}><h2>Watch Tower</h2><Settings /></div>
  <div className={wt.list}><Sections board={team} titles={teamSections} /></div>
</div>;

// Northstar's Watch Tower on Only mine, with the toast an agent's question raises (notification-toasts.tsx, sonner.tsx).
export const MineWithToast = () => <div className={styles.window} aria-hidden inert>
  <div className={`${wt.preview} ${styles.still} ${styles.faded}`}>
    <div className={wt.pageHeader}><h2>Watch Tower</h2><Settings /></div>
    <div className={wt.list}><Sections board={mine} titles={mineSections} /></div>
  </div>
  <div className={styles.toast}>
    <span className={styles.close}><X /></span>
    <div className={styles.toastBody}>
      <span className={styles.toastTitle}><RuntimeIcon runtime="claude-code" /><span>is waiting for your input</span></span>
      <b>{mine.waiting_input![0].title}</b>
      <p>{question}</p>
    </div>
    <span className={styles.view}>View</span>
  </div>
</div>;

// Board pieces: thread-board.tsx columns and thread-card.tsx cards.
function Card({ row, bucket }: { row: Row; bucket: Bucket }) {
  const settled = bucket === "needs_review" || bucket === "done";
  return <div className={wt.card}>
    <span className={wt.cardTitle}>
      {row.task && <TaskChip task={{ ...row.task, name: undefined }} />}<strong>{row.title}</strong>
      {settled ? row.unread ? <i className={`${styles.unread} ${styles.cardDot}`} /> : null : <span className={`${wt.status} ${styles.cardStatus}`} data-bucket={bucket}><Glyph bucket={bucket} />{words[bucket]}</span>}
    </span>
    <span className={wt.cardMeta}>
      <span className={wt.cardProject}><span data-project>Northstar</span>{row.group && <span>{row.group} threads</span>}{row.branch && <span className={wt.branch}><GitBranch />{row.branch}</span>}</span>
      <span className={wt.cardEnd}>{row.added !== undefined && <span className={wt.changes}><span>+{row.added}</span><span>−{row.removed}</span></span>}<Icon row={row} /><span className={styles.cardAge}>{row.age}</span></span>
    </span>
  </div>;
}

// Steps 1 and 2 are Board columns, so each card shows its state in color; step 3 is the list, as below 640px.
const Column = ({ bucket }: { bucket: Bucket }) => <div className={`${styles.fragment} ${styles.panel} ${styles.boardStep}`}>
  <section className={wt.column}>
    <header><svg aria-hidden viewBox="0 0 8 8" className={`${wt.columnDot} ${wt[bucket]}`}><circle cx="4" cy="4" r="4" /></svg><h3>{mineSections[bucket][0]}</h3></header>
    <div className={`${wt.cards} ${styles.stepCards}`}>{mine[bucket]!.slice(0, 2).map(row => <Card key={row.title} row={row} bucket={bucket} />)}</div>
  </section>
</div>;
export const Waiting = () => <Column bucket="waiting_input" />;
export const FailedRun = () => <Column bucket="failed" />;
export const AwaitingReview = () => <div className={`${styles.fragment} ${styles.panel} ${styles.step}`}><div className={wt.list}><Section bucket="needs_review" rows={mine.needs_review!} titles={mineSections} /></div></div>;

// Only mine with Needs your review selected and its bulk actions showing (thread-list.tsx SectionBulkActions).
const bulk = <span className={styles.bulk}>
  <small>{mine.needs_review!.length} selected</small><span className={styles.read}>Mark as read</span><span>Mark as done</span><span className={styles.delete}>Delete</span><span className={styles.clear}><X /></span>
</span>;
export const CloseOut = () => <div className={`${styles.window} ${styles.batch}`} aria-hidden inert>
  <div className={`${wt.preview} ${styles.still} ${styles.faded}`}>
    <div className={wt.pageHeader}><h2>Watch Tower</h2><Settings /></div>
    <div className={wt.list}>
      <Section bucket="needs_review" rows={mine.needs_review!} titles={mineSections} actions={bulk} />
      <Section bucket="done" rows={mine.done!} titles={mineSections} />
    </div>
  </div>
</div>;

// Usage: project-usage-dashboard.tsx SectionCard, ShareBarList and the Most expensive tasks table. Each sits in one slot, top-aligned.
const usd = (value: number) => `$${value.toFixed(2)}`;
type Bar = { label: string; detail?: React.ReactNode; value: number; size?: number; color?: string };
const Bars = ({ rows }: { rows: Bar[] }) => {
  const max = Math.max(...rows.map(row => row.size ?? row.value));
  return <div className={styles.bars}>{rows.map(row => <div key={row.label}>
    <span className={styles.barHead}><span>{row.color && <i style={{ background: row.color }} />}<b>{row.label}</b></span><small>{row.detail}{usd(row.value)}</small></span>
    <span className={styles.track}><span style={{ width: `${((row.size ?? row.value) / max) * 100}%`, background: row.color ?? "var(--chart-1)" } as CSSProperties} /></span>
  </div>)}</div>;
};
const Slot = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => <div className={`${styles.fragment} ${styles.slot} ${className}`}>{children}</div>;
const UsageCard = ({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) => <Slot><div className={styles.usageCard}><h4>{title}</h4><p>{hint}</p>{children}</div></Slot>;
export const SpendByMember = () => <UsageCard title="Spend by member" hint="User running the Convoy CLI"><Bars rows={members.map(([label, value]) => ({ label, value }))} /></UsageCard>;
// The bars scale by tokens, as the product's; a narrow card drops the token count from the detail.
export const TokensByModel = () => <UsageCard title="Tokens by model" hint="Share of all tokens · cost"><Bars rows={models.map(([label, tokens, share, value, color]) => ({ label, detail: <><span className={styles.tokens}>{tokens} tokens · </span>{share}% · </>, value, size: share, color }))} /></UsageCard>;
export const ExpensiveTasks = () => {
  const max = tasks[0][4];
  return <UsageCard title="Most expensive tasks" hint="Spend attributed via thread → task association">
    <div className={styles.taskTable}>
      <span className={styles.th}><span>Task</span><span>Tokens</span><span>Runs</span><span>Cost</span></span>
      {tasks.map(([ref, name, tokens, runs, cost]) => <span key={name} className={styles.tr}>
        <span className={styles.taskCell}><code>{ref}</code><span>{name}</span></span><span>{tokens}</span><span>{runs}</span>
        <span className={styles.costCell}><span><i style={{ width: `${(cost / max) * 100}%` }} /></span>{usd(cost)}</span>
      </span>)}
    </div>
  </UsageCard>;
};

// The composer footer's cost chip with its popover open (cost-indicators.tsx): NS-142's total, then this thread's.
const breakdown = (label: string, total: number, lines: [string, string, number, number][]) => <div className={styles.cost}>
  <small>{label}</small><b>{usd(total)} total</b>
  {lines.map(([model, tokens, share, value]) => <span key={model}><span>{model}</span><span>{tokens} tokens · {share}% · {usd(value)}</span></span>)}
</div>;
export const CostChip = () => <Slot className={styles.costScene}>
  <div className={styles.popover}>
    {breakdown("Task cost", 162.4, [["claude-opus-5-5", "6.1m", 65, 109.9], ["gpt-6.2", "3.3m", 35, 52.5]])}
    {breakdown("Thread cost", 41.8, [["gpt-6.2", "2.6m", 100, 41.8]])}
  </div>
  <div className={styles.composer}><PreviewComposer cost="$162.40 / $41.80" /></div>
</Slot>;

// The CLI: apps/cli src/commands/threads/{list,done,send,get}.ts and their output. `list` shows your own threads in the project.
const id = { retries: "ms7b2k9dq4c8x1f0v6m3h5ty2r8kq0zn", pick: "ms7c4q1vd8k2x0m5h9tf3r6ye1n8kp2w", worker: "ms7f2d8kq5c1x9v0m4h7ty3r6b2kn8ja", group: "ms7a8d3kx6q1c9v2m0h5tf7r4y1nb3qz", attempts: "ms7e9m3hx1q6c0v8k2d5tf4r7y1nb6pz", replay: "ms7d6h2qx9c4v1m8k0t3fy5r2e7nb9kw", docs: "ms7g3f8kx2q5c0v9m1h6ty4r7d2nb8pa", endpoint: "ms7h5j1qd9k3x6c2v8m0tf4y7r1eb5nz", guide: "ms7j8k4xq2c7v0m5h9t1fy6r3d8nb2ka" };
const listed = [["retries", "Add retry handling for failed deliveries", "streaming codex alex-mbp"], ["pick", "Pick a retry limit", "waiting_input claude-code alex-mbp"], ["worker", "Fix the worker test", "failed codex alex-mbp"], ["docs", "Document webhook authentication", "waiting_input claude-code alex-mbp"], ["endpoint", "Fix the endpoint form validation", "failed codex alex-mbp"], ["group", "Review the retry changes", "group 3 children needs_attention"], ["attempts", "Show attempts in the delivery history", "completed codex alex-mbp"], ["replay", "Add a replay button to deliveries", "completed codex alex-mbp"], ["guide", "Explain retry limits in the guide", "completed claude-code alex-mbp"]] as const;
const session: Shell = [
  ["convoy threads list", [`Found ${listed.length} thread(s):`, ...listed.map(([key, title, status]) => [`  ${id[key]} ${title} `, ["dim", `[${status}]`]] as (string | ["dim", string])[])]],
  [`convoy threads send ${id.pick} "Cap it at five attempts."`, [[["ok", "✓"], " Message queued"], [["dim", "  Message ID: mh7d3k8vq1c6x2f9m0t5hy4r7e1nb2gs"]]]],
  [`convoy threads get ${id.pick}`, ["Pick a retry limit", `  ID: ${id.pick}`, "  Done: no", "  Last activity: 2026-12-09T08:14:22.000Z", "  Status: streaming", "  Runtime: claude-code", "  Model: claude-opus-5-5 (effort: high)"]],
  [`convoy threads done ${id.attempts}`, [[["ok", "✓"], " Thread marked done"]]],
];
export const CliCommands = () => <div className={styles.cli} aria-hidden inert>
  <div className={styles.cut}><Terminal session={session} /></div>
  <div className={styles.tools}><small>MCP tools</small><ul>{["list_threads", "get_thread", "send_thread_message", "mark_thread_done"].map(tool => <li key={tool}>{tool}</li>)}</ul></div>
</div>;
