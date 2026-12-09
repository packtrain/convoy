import type { ReactNode } from "react";
import { Bug, Check as CheckIcon, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleCheck, CircleHelp, CircleMinus, CircleX, Ellipsis, FileDiff, FileText, GitCommitHorizontal, GitPullRequest, ListChecks, ListTodo, Plus, Settings, Sparkles, TriangleAlert, Wrench, X } from "lucide-react";
import { threads } from "../fixtures";
import { Terminal, type Shell } from "../project-organization/fragments";
import { PreviewComposer } from "../preview-composer";
import { RuntimeIcon } from "../runtime-icons";
import { commits, githubChecks, pullRequest as pr, threads as prThreads } from "../pull-request/fixtures";
import { bugFix, judgments, type Check, type Result, type Status } from "./fixtures";
import styles from "./fragments.module.css";

// Crops for the Checks and evidence page. Sources are named per crop; rows follow components/blocks/checks/check-row.tsx.
// One story: NS-142's Bug fix Checklist, answered by Alex Morgan's "Implement retries" thread, then PR #128 that ships it.
const task = { id: threads[0].id, title: threads[0].title };
const glyphs: Record<Status | "pending", { Icon: typeof Circle; word: string }> = {
  passed: { Icon: CircleCheck, word: "Passed" },
  warning: { Icon: TriangleAlert, word: "Warning" },
  failed: { Icon: CircleX, word: "Failed" },
  not_performed: { Icon: CircleMinus, word: "Not performed" },
  pending: { Icon: Circle, word: "Pending" },
};
const Glyph = ({ status }: { status: Status | "pending" }) => { const { Icon, word } = glyphs[status]; return <Icon aria-label={word} className={styles[status]} />; };

/** summarizeChecks: a warning's claim held, so it counts as passed; the tail lists the rest. */
function summary(checks: Check[]) {
  const statuses = checks.map(check => check.results[0]?.status ?? "pending");
  const count = (status: string) => statuses.filter(value => value === status).length;
  const rest = (["failed", "warning", "not_performed", "pending"] as const).filter(status => count(status)).map(status => `${count(status)} ${glyphs[status].word.toLowerCase()}`);
  const overall: Status | "pending" = statuses.includes("failed") ? "failed" : statuses.includes("warning") ? "warning" : statuses.every(status => status === "passed") ? "passed" : "pending";
  return { count: `${count("passed") + count("warning")}/${statuses.length}`, rest, overall };
}

const thread = "ms7b2k9dq4c8x1f0v6m3h5ty2r8kq0zn";

// Drawn screenshots of NS's delivery history at 390px, cropped square like gallery thumbnails (size-32 object-cover):
// the top of the screen, then the failing row up close. Only the latest attempt has a next retry, so only its Retry wraps.
const attempts = [["504", "Attempt 3", "Next retry in 4m"], ["503", "Attempt 2", "2:14 PM"], ["500", "Attempt 1", "2:13 PM"]];
const Screenshot = ({ name, zoom }: { name: string; zoom: boolean }) => <span role="img" aria-label={name} className={styles.shot}>
  <span aria-hidden className={styles.screen} data-zoom={zoom || undefined}>
    <span className={styles.statusBar}><b>9:41</b><span>5G 87%</span></span>
    <span className={styles.appBar}><ChevronLeft />Delivery history</span>
    <span className={styles.event}><b>invoice.paid</b><small>api.acme.dev/hooks/billing</small><i>Failing</i></span>
    <small className={styles.section}>Attempts</small>
    {attempts.map(([code, label, when], i) => <span key={label} className={styles.attempt} data-wraps={i === 0 || undefined}>
      <i>{code}</i><b>{label}</b><small>{when}</small><em>Retry</em>
    </span>)}
  </span>
</span>;

type Surface = "tab" | "task" | "transcript" | "card";
/**
 * One Check: the one-line header (status, label, value, badges, time, chevron), and when open the card with the
 * note, attachments, older results and the Reported footer. `framed` surfaces stack the parts without the tinted card.
 */
function Row({ check, surface, open = false, history = false, outdated = false, notReported = false, viewing }: { check: Check; surface: Surface; open?: boolean; history?: boolean; outdated?: boolean; notReported?: boolean; /** The thread on screen, whose own results show their time only. */ viewing?: string }) {
  const [latest, ...older] = notReported ? [] : check.results;
  const framed = surface === "transcript" || surface === "card";
  const where = (result: Result) => `${result.ago}${result.thread && result.thread !== viewing ? `${result.by ? ` by ${result.by}` : ""} in “${result.thread}”` : ""}`;
  return <div className={styles.row} data-surface={surface} data-open={(open && latest) || undefined}>
    <div className={styles.rowHead}>
      <Glyph status={latest?.status ?? "pending"} />
      <span className={styles.label} data-pending={!latest || undefined}>{check.label}</span>
      {latest?.value && <span className={styles.value}>{latest.value}</span>}
      {outdated && <span className={`${styles.badge} ${styles.warningText}`}>Outdated</span>}
      {surface === "tab" && <span className={styles.time}>{latest ? latest.ago : "Pending"}</span>}
      {surface === "transcript" && !latest && <span className={styles.time}>Not reported</span>}
      {latest ? <ChevronRight className={styles.chevron} /> : <span className={styles.chevronSpace} />}
    </div>
    {open && latest && <div className={framed ? styles.stack : styles.card}>
      {latest.note && <Part title="Description"><p>{latest.note}</p></Part>}
      {(latest.files || latest.images || latest.artifact) && <Part title="Attachments">
        {latest.artifact && <span className={styles.pill}><FileText /><span>{latest.artifact}</span></span>}
        {latest.files && <span className={styles.files}>{latest.files.map(([name, size]) => <File key={name} name={name} size={size} />)}</span>}
        {latest.images && <span className={styles.gallery}>{latest.images.map((name, i) => <Screenshot key={name} name={name} zoom={i === 1} />)}</span>}
      </Part>}
      {history && older.length > 0 && <Part title={older.length === 1 ? "Older result" : "Older results"}>
        {older.map(result => <div key={result.ago} className={styles.older}>
          <Glyph status={result.status} />
          <div><p>{result.value ?? glyphs[result.status].word}{result.note && ` · ${result.note}`}</p><small>{where(result)}</small>{result.files?.map(([name, size]) => <File key={name} name={name} size={size} />)}</div>
        </div>)}
      </Part>}
      {!framed || surface === "card" ? <footer className={styles.footer}><span>Reported {where(latest)}</span>{older.length > 0 && <span className={styles.toggle}>{older.length} older {older.length === 1 ? "result" : "results"}<ChevronDown data-up={history || undefined} /></span>}</footer> : null}
    </div>}
  </div>;
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => <div className={styles.part}><small>{title}</small>{children}</div>;
// thread-attachment-card.tsx
const File = ({ name, size }: { name: string; size: string }) => <span className={styles.file}><span><FileText /></span><span><b>{name}</b><small>{size}</small></span></span>;

// task-checks-section.tsx with surface="tab": the 41px toolbar (Checks, help, pass count, Run checks), then the rows.
function ChecksToolbar({ checks, menu = false }: { checks: Check[]; menu?: boolean }) {
  return <div className={styles.toolbar}>
    <b>Checks</b><CircleHelp className={styles.help} />
    <span className={styles.count}>{summary(checks).count}</span>
    <span className={styles.runChecks} data-pressed={menu || undefined}><ListChecks />Run checks<ChevronDown /></span>
  </div>;
}

// thread-header.tsx and a reply's end: assistant text, then reply-checks.tsx's card.
function ReplyChecksCard({ checks = bugFix }: { checks?: Check[] }) {
  const { count, rest, overall } = summary(checks);
  return <div className={styles.replyCard}>
    <div className={styles.cardHead}><span className={styles.tile}><Glyph status={overall} /></span><span className={styles.cardTitle}><b>{count} checks passed</b><small>{["Bug fix", ...rest].join(" · ")}</small></span></div>
    <ul>{checks.map(check => <li key={check.key}><Row check={check} surface="transcript" /></li>)}</ul>
  </div>;
}

// The thread page with the sidebar's Checks tab open (thread-sidebar-tabs.tsx, evidence-panel.tsx). The tab lists the task's
// Checks with their latest results; Mobile layout is open, as image rows start. The stage keeps the tab's right edge in frame
// (data-end) and crops the thread; on a phone the tab row and the thread drop out. The composer cuts the reply's card to its head.
export function ChecksTabStage() {
  return <div className={styles.workspace} data-fit data-end>
    <div className={styles.thread}>
      <header className={styles.threadHeader}><Bug className={styles.bug} /><span className={styles.ref}>{task.id}</span><h3>Implement retries</h3><RuntimeIcon runtime="codex" /></header>
      <div className={styles.transcript}>
        <div className={styles.user}>Fix NS-142, then run the checks.</div>
        <div className={styles.tool}><Wrench /><span>Worked for 6m</span><ChevronRight /></div>
        <p>Retries now back off and stop after five attempts. Four of five checks have results. Mobile layout fails: the Retry button wraps under the status at 390px.</p>
        <ReplyChecksCard />
      </div>
      <div className={styles.composer}><PreviewComposer model={{ runtime: "codex", label: "GPT-6 Luna" }} worktree="retry-backoff" /></div>
    </div>
    <div className={styles.sidebar}>
      <div className={styles.tabs}><span><FileDiff />Changes</span><span><ListTodo />Tasks</span><span data-active><ListChecks />Checks</span><span><Bug className={styles.bug} />{task.id}<X /></span></div>
      <ChecksToolbar checks={bugFix} />
      <div className={styles.rows}>{bugFix.map(check => <Row key={check.key} check={check} surface="tab" open={check.key === "mobile"} viewing="Implement retries" />)}</div>
    </div>
  </div>;
}

// reply-checks.tsx: the reply's own answers, with "Not reported" for a Check this run skipped.
export const ReplyCard = () => <div className={`${styles.fragment} ${styles.reply}`}><ReplyChecksCard /></div>;

// task-checks-section.tsx in the task sidebar, seen by Sam Rivera: compact rows, the badge Checklist selector, and a
// teammate's result that names who reported it and in which thread, as plain text. Mobile layout is folded by hand.
export function TaskSidebarChecks() {
  return <div className={`${styles.fragment} ${styles.taskChecks}`}>
    <div className={styles.taskHead}><b>Checks</b><span className={styles.passCount}>{summary(bugFix).count}</span><CircleHelp className={styles.help} /><span className={styles.select}>Bug fix<ChevronDown /></span></div>
    {bugFix.map(check => <Row key={check.key} check={check} surface="task" open={check.key === "schema"} />)}
  </div>;
}

// Section 2: one Checks-tab row each, open on its value's reason, artifact pill or Not performed note.
const Single = ({ check }: { check: Check }) => <div className={`${styles.fragment} ${styles.single}`}><Row check={check} surface="tab" open /></div>;
export const MergeRisk = () => <Single check={judgments[0]} />;
export const TestCases = () => <Single check={judgments[1]} />;
export const NotPerformed = () => <Single check={judgments[2]} />;

// Settings → Checks (checks-settings-section.tsx): the catalog in key order, cut after its first rows, then the Checklists
// with their task type and Pull requests pills (checklist-dialog.tsx) and their Checks joined by " · ". The Pull requests
// group a PR default adds fades out at the foot.
const catalog = [
  ["Architecture changes", "architecture", "List new modules and dependencies, and any module whose interface changed."],
  ["Extra database requests", "db-requests", "Count database reads and writes per request. Warn on any new one."],
  ...judgments.slice(0, 1).map(check => [check.label, check.key, check.instruction]),
  ...bugFix.filter(check => ["mobile", "performance", "regression"].includes(check.key)).map(check => [check.label, check.key, check.instruction]),
];
const checklists: [name: string, pill: ReactNode, checks: string][] = [
  ["Bug fix", <span key="bug" className={styles.typePill}><Bug className={styles.bug} />Bug</span>, bugFix.map(check => check.label).join(" · ")],
  ["Feature", <span key="feature" className={styles.typePill}><Sparkles className={styles.feature} />Feature</span>, "All tests pass · Test cases · UI verified · Merge risk"],
  ["Pull request review", <span key="pr" className={styles.typePill}><GitPullRequest />Pull requests</span>, "Regression test covers retries · Extra database requests · Performance impact · Architecture changes"],
];
const CatalogRow = ({ name, badge, detail }: { name: string; badge: ReactNode; detail: string }) => <div className={styles.catalogRow}>
  <span className={styles.catalogText}><span className={styles.catalogName}><b>{name}</b>{badge}</span><small>{detail}</small></span>
  <span className={styles.more}><Ellipsis /></span>
</div>;
export function SettingsChecks() {
  return <div className={styles.settings} aria-hidden inert>
    <div className={styles.pageHeader}><b>Checks</b><p>Checks are claims agents prove with evidence. A checklist groups them and can be a task type&apos;s default.</p></div>
    <div className={styles.group}>
      <div className={styles.groupHead}><b>Checks</b><span className={styles.outline}><Plus />Create check</span></div>
      <div className={`${styles.list} ${styles.cut}`}>{catalog.map(([name, key, instruction]) => <CatalogRow key={key} name={name} badge={<code className={styles.key}>{key}</code>} detail={instruction} />)}</div>
    </div>
    <div className={styles.group}>
      <div className={styles.groupHead}><b>Checklists</b><span className={styles.outline}><Settings />Defaults</span><span className={styles.outline}><Plus />Create checklist</span></div>
      <div className={styles.list}>{checklists.map(([name, pill, detail]) => <CatalogRow key={name} name={name} badge={pill} detail={detail} />)}</div>
    </div>
    <div className={styles.group}>
      <div className={styles.groupHead}><b>Pull requests</b></div>
      <div className={styles.publish}><Publish /></div>
    </div>
  </div>;
}

// run-checks-menu.tsx (w-56, align end): Pending and failed, All checks, then Switch checklist with the current one checked.
export function RunChecksMenu() {
  return <div className={`${styles.fragment} ${styles.menuScene}`}>
    <ChecksToolbar checks={bugFix} menu />
    <div className={styles.rows}>{bugFix.map(check => <Row key={check.key} check={check} surface="tab" viewing="Implement retries" />)}</div>
    <div className={styles.menu}>
      <span className={styles.item} data-focused>Pending and failed</span>
      <span className={styles.item}>All checks</span>
      <span className={styles.separator} />
      <span className={styles.menuLabel}>Switch checklist</span>
      {["No checks", ...checklists.map(([name]) => name)].map(name => <span key={name} className={`${styles.item} ${styles.radio}`}><span>{name}</span>{name === "Bug fix" && <><small>Default</small><CheckIcon /></>}</span>)}
    </div>
  </div>;
}

// The message Pending and failed sends (runChecksPrompt), cut after its two Checks. User text shows as typed, backticks too.
const prompt = ["Run the pending and failed checks for this task:", "", ...bugFix.filter(check => (check.results[0]?.status ?? "failed") === "failed").map(check => `- \`${check.key}\` ${check.label}: ${check.instruction}`), "", `Report each Check with its own \`convoy threads attach ${thread} [file...] --check <key>\` command`].join("\n");
export const RunChecksMessage = () => <div className={`${styles.fragment} ${styles.message}`}><div className={styles.user}>{prompt}</div></div>;

// A rerun's row: the newer result, and the older one under the footer's toggle.
export const RowHistory = () => <div className={`${styles.fragment} ${styles.single}`}><Row check={bugFix[1]} surface="tab" open history viewing="Implement retries" /></div>;

// pull-request-overview.tsx for PR #128: the Pull request checks card (pull-request-checks-card.tsx) unfolded, GitHub checks
// without Convoy's own runs, NS-142's task checks card with Fix, Commits, and the details sidebar.
const prRows: { check: Check; outdated?: boolean }[] = [
  { check: { key: "regression-pr", label: "Regression test covers retries", instruction: "", results: [{ status: "passed", ago: "2h ago" }] } },
  { check: { key: "db-requests", label: "Extra database requests", instruction: "", results: [{ status: "warning", value: "+1 per retry", ago: "2h ago" }] } },
  { check: { key: "performance-pr", label: "Performance impact", instruction: "", results: [{ status: "passed", value: "Low", ago: "5h ago" }] }, outdated: true },
  { check: { key: "architecture", label: "Architecture changes", instruction: "", results: [] } },
];
function ChecksCard({ title, subtitle, overall, action, chevron = "right", children }: { title: ReactNode; subtitle: string; overall: Status | "pending"; action?: ReactNode; chevron?: "right" | "down"; children?: ReactNode }) {
  return <div className={styles.prCard}>
    <div className={styles.cardHead}>
      <span className={styles.tile}><Glyph status={overall} /></span>
      <span className={styles.cardTitle}><b>{title}</b><small>{subtitle}</small></span>
      <span className={styles.cardActions}>{action}</span>
      <ChevronRight className={styles.cardChevron} data-open={chevron === "down" || undefined} />
    </div>
    {children && <ul>{children}</ul>}
  </div>;
}
export function PullRequestStage() {
  const taskChecks = summary(bugFix);
  return <div className={styles.prPage}>
    <div className={styles.prMain}>
      <h3 className={styles.prTitle}>{pr.title} <span>#{pr.number}</span></h3>
      <p className={styles.branches}><b>{pr.author}</b> · <code>{pr.base}</code> ← <code>{pr.head}</code> · opened yesterday</p>
      <ChecksCard title="Pull request checks: 3/4" subtitle="Pull request review · 1 warning · 1 pending · Outdated" overall="warning" chevron="down" action={<span className={styles.outline}><ListChecks />Run checks</span>}>
        {prRows.map(({ check, outdated }) => <li key={check.key}><Row check={check} surface="card" outdated={outdated} /></li>)}
      </ChecksCard>
      <ChecksCard title={`GitHub checks: ${githubChecks.length}/${githubChecks.length}`} subtitle={`${githubChecks.length} successful checks`} overall="passed" />
      <ChecksCard title={<>{task.id} task checks</>} subtitle={[`${taskChecks.count} passed`, "Bug fix", ...taskChecks.rest].join(" · ")} overall={taskChecks.overall} action={<span className={styles.ghost}>Fix</span>}>
        {bugFix.filter(check => !["passed", "warning"].includes(check.results[0]?.status ?? "")).map(check => <li key={check.key}><Row check={check} surface="card" /></li>)}
      </ChecksCard>
      <div className={styles.prCard}><div className={styles.cardHead}><span className={styles.tile}><GitCommitHorizontal /></span><span className={styles.cardTitle}><b>Commits: {commits.length}</b><small>Latest: {commits[0].message} · {commits[0].ago}</small></span><ChevronRight className={styles.cardChevron} /></div></div>
    </div>
    <aside className={styles.prSidebar}>
      <h5>Status</h5><p><GitPullRequest className={styles.open} />Open</p>
      <h5>Threads</h5>
      {prThreads.slice(0, 2).map(thread => <p key={thread.title}><span className={styles.truncate}>{thread.title}</span><RuntimeIcon runtime={thread.runtime} /></p>)}
      <h5>Tasks</h5><p><Bug className={styles.bug} /><small className={styles.nowrap}>{task.id}</small><span className={styles.truncate}>{task.title}</span></p>
      <h5>Branch</h5><p><CircleCheck className={styles.passed} />Up to date with {pr.base}</p>
    </aside>
  </div>;
}

// Settings → Pull requests (pull-request-checks-settings.tsx): the default Checklist and the publish switch, both on.
const Publish = () => <div className={styles.setting}><span><b>Publish results to the Git host</b><small>On GitHub, each Pull request check result becomes a check run on the PR&apos;s commit.</small></span><span className={styles.switch} /></div>;
export function PublishSetting() {
  return <div className={`${styles.fragment} ${styles.publish}`}>
    <div className={styles.setting}><span><b>Default checklist</b><small>Every pull request gets this checklist unless someone picks another one on it. Build checklists in Checks.</small></span><span className={styles.select}>Pull request review<ChevronDown /></span></div>
    <Publish />
  </div>;
}

// apps/cli src/commands/threads/{checks,attach}.ts: the list an agent reads, cut after its first Checks, then two reports. Status words print with
// "_" as a space; the attach footer gives every run its --message-id and --session-id.
const ids = "--message-id mh7e3c1vb5q9k2d8w4t6y0zx1n8kpq3r --session-id m17f4d8ka2c6v9b3x5q1w7ty0e8kr2hj";
const list: Shell = [
  [`convoy threads checks ${thread}`, bugFix.flatMap(check => {
    const [current] = check.results;
    return [`${check.key}  ${check.label}  [${current?.status.replace("_", " ") ?? "pending"}]`, `  ${check.instruction}`, ...(current?.value ? [`  Value: ${current.value}`] : []), ...(current?.note ? [[["dim", `  Note: ${current.note}`]] as [["dim", string]]] : [])];
  }).concat([" ", [["dim", "Report one with: convoy threads attach <thread> [file...] --check <key> --passed | --warning | --failed | --not-performed [--value <answer>] [--artifact <id>] --note <why>"]]])],
];
const reports: Shell = [
  [`convoy threads attach ${thread} delivery-history.png retry-row.png --check mobile --passed ${ids}`, [[["ok", "✓"], " Attached 2 files to the reply"], [["ok", "✓"], " Reported check mobile: passed"]]],
  [`convoy threads attach ${thread} queries.log --check performance --passed --value Low ${ids}`, [[["ok", "✓"], " Attached 1 file to the reply"], [["ok", "✓"], " Reported check performance: passed (Low)"]]],
];
const tools = ["get_checks", "list_checks", "create_check", "update_check", "delete_check", "list_checklists", "create_checklist", "update_checklist", "delete_checklist", "update_task"];
export const CliCommands = () => <div className={styles.cli} aria-hidden inert>
  <div className={styles.cut}><Terminal session={list} /></div>
  <Terminal session={reports} />
  <div className={styles.tools}><small>MCP tools</small><ul>{tools.map(tool => <li key={tool}>{tool}</li>)}</ul></div>
</div>;
