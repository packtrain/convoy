import type { ReactNode } from "react";
import { Bot, Bug, CalendarDays, Check, ChevronDown, ChevronRight, ChevronsDownUp, CircleHelp, Columns2, Download, FileText, Folder, FolderGit2, GitBranch, GitCommitHorizontal, GitFork, GitGraph, HardDrive, KeyRound, Laptop, List, Loader2, Monitor, MoreHorizontal, PanelRight, Plus, RefreshCw, RotateCcw, Search, Server, Sparkles, SquareTerminal, Clock3, Trash2, WrapText, X } from "lucide-react";
import { threads } from "../fixtures";
import { projectPeople, tasks } from "../project-organization/fixtures";
import { Terminal, type Shell } from "../project-organization/fragments";
import { PreviewComposer } from "../preview-composer";
import { chapters, commits } from "../pull-request/fixtures";
import { RuntimeIcon } from "../runtime-icons";
import styles from "./fragments.module.css";

// Crops for the Environments page. Sources are named per crop.
// One story: Maya Chen's Northstar project (alias NS) set up on her dev box (key `ns`) and its Docker sandbox (`northstar-ns`, as `ns` is taken in
// the project), not yet on her laptop. Her laptop also runs the `review` container; the TUI reaches the dev box over SSH.
const task = { id: threads[0].id, title: threads[0].title, icon: Bug, color: "#ef4444" };
const codex = { runtime: "codex", label: "GPT-6 Luna" } as const;
const firstMessage = "Implement the retry plan on NS-142. Keep the delivery ID stable across attempts and run the delivery tests.";

type Mode = "shared" | "isolated";
const Dot = ({ online }: { online: boolean }) => <span className={styles.dot} data-online={online} />;
const ModeBadge = ({ mode }: { mode: Mode }) => <span className={styles.badge}>{mode}</span>;

// environments-section.tsx: one row per enrolled machine, name, mode, hostname when it differs, presence and setup count.
type Machine = { name: string; mode: Mode; online: boolean; detail: string; projects?: [name: string, organization: string, folder: string][] };
function SettingsRow({ machine }: { machine: Machine }) {
  return <div className={styles.settingsRow}>
    <div className={styles.settingsHead}>
      <span className={styles.iconButton}><ChevronRight data-open={Boolean(machine.projects)} /></span>
      <span className={styles.settingsName}>
        <span className={styles.nameLine}><Dot online={machine.online} /><b>{machine.name}</b><ModeBadge mode={machine.mode} /></span>
        <small>{machine.detail}</small>
      </span>
      <span className={styles.iconButton}><MoreHorizontal /></span>
    </div>
    {machine.projects && <ul className={styles.settingsProjects}>
      {machine.projects.map(([name, organization, folder]) => <li key={name}><span><span>{name}</span><span className={styles.muted}>{organization}</span></span><code>{folder}</code></li>)}
    </ul>}
  </div>;
}

const machines: Machine[] = [
  { name: "MacBook Pro", mode: "shared", online: true, detail: "maya-mbp · Online · 4 projects set up" },
  { name: "dev-box", mode: "shared", online: true, detail: "Online · 3 projects set up" },
  { name: "sandbox", mode: "isolated", online: true, detail: "dev-box/sandbox · Online · 1 project set up" },
  { name: "ci-vm", mode: "isolated", online: false, detail: "Last seen 2 days ago · 2 projects set up" },
];

// Settings → Environments with four machines: a laptop, a dev box, a Docker container on it, and a VM that's off.
export function SettingsList() {
  return <div className={`${styles.fragment} ${styles.settings}`}>
    <h3>Environments</h3>
    <p className={styles.muted}>Machines you enrolled. Each runs your threads in every organization.</p>
    <span className={styles.outlineButton}><Plus />Add environment</span>
    <div className={styles.rows}>{machines.map(machine => <SettingsRow key={machine.name} machine={machine} />)}</div>
  </div>;
}

// One isolated server running three organizations' projects, expanded to list them with their folders.
export const ClientServer = () => <div className={`${styles.fragment} ${styles.settings}`}><div className={styles.rows}>
  <SettingsRow machine={{ name: "client-box", mode: "isolated", online: true, detail: "Online · 3 projects set up", projects: [
    ["Storefront", "Acme", "/srv/convoy-workspaces/sf"],
    ["Billing API", "Globex", "/srv/convoy-workspaces/bill"],
    ["Mobile app", "Initech", "/srv/convoy-workspaces/app"],
  ] }} />
</div></div>;

// working-directory-selector.tsx: a group per profile, headed by its environment's name, mode and profile key,
// then not-set-up-group.tsx, the owner's other environments with Set up (no heading).
type Profile = { name: string; mode: Mode; online: boolean; key: string; path: string; checked?: boolean };
const devBox: Profile = { name: "dev-box", mode: "shared", online: true, key: "ns", path: "/home/maya/convoy/ns", checked: true };
// setupRequests.ts: an isolated container's folder is its key under the launcher's /workspace.
const profiles: Profile[] = [devBox, { name: "sandbox", mode: "isolated", online: true, key: "northstar-ns", path: "/workspace/northstar-ns" }];
type Offered = { name: string; mode: Mode; online: boolean };
const OfferedRow = ({ environment }: { environment: Offered }) => <span className={styles.item}>
  <span className={styles.offered}><Dot online={environment.online} /><span>{environment.name}</span><ModeBadge mode={environment.mode} /></span>
  <span className={styles.chip}>Set up</span>
</span>;
// A profile's group: heading, then its folder, named by the folder's last segment.
const ProfileGroup = ({ profile }: { profile: Profile }) => <div className={styles.group}>
  <p className={styles.heading}><Dot online={profile.online} /><span>{profile.name}</span><ModeBadge mode={profile.mode} /><span className={styles.badge} data-key>{profile.key}</span><MoreHorizontal className={styles.end} /></p>
  <span className={styles.item} data-focused={profile.checked || undefined}>
    <span className={styles.folder}><span>{profile.path.split("/").pop()}</span><small>{profile.path}</small></span>
    {profile.checked && <Check className={styles.check} />}
  </span>
</div>;
function DirectoryMenu({ offered }: { offered: Offered[] }) {
  return <div className={`${styles.menu} ${styles.directoryMenu}`}>
    <div className={styles.search}><Search />Search working directories...</div>
    {profiles.map(profile => <ProfileGroup key={profile.name} profile={profile} />)}
    <div className={styles.group}>{offered.map(environment => <OfferedRow key={environment.name} environment={environment} />)}</div>
  </div>;
}

// profile-hover-card.tsx beside the menu, as the pointer rests on dev-box's heading: profile-details.tsx lines, agents and folders.
const details: [icon: ReactNode, label: string, value: string][] = [
  [<HardDrive key="e" />, "Environment", "dev-box"], [<Monitor key="m" />, "Machine", "dev-box"], [<KeyRound key="k" />, "Profile key", "ns"],
  [<SquareTerminal key="v" />, "CLI version", "v0.207.2"], [<Clock3 key="c" />, "Connection", "Connected 20 minutes ago"], [<CalendarDays key="d" />, "Created", "2 Dec 2026, 09:14"],
];
const ProfileCard = () => <div className={styles.hoverCard}>
  <div className={styles.cardHead}><span><b>dev-box</b><small>CLI profile</small></span><span className={styles.onlinePill}><Dot online />Online</span></div>
  <div className={styles.cardLines}>{details.map(([icon, label, value]) => <span key={label}>{icon}<span className={styles.muted}>{label}</span><span>{value}</span></span>)}</div>
  <div className={styles.cardPart}><p className={styles.cardHeading}><span><Bot />Available agents</span></p>
    <span className={styles.runtime}><span>Codex</span><code>0.130.0 · 12 models</code></span>
    <span className={styles.runtime}><span>Claude Code</span><code>2.1.4 · 6 models</code></span>
  </div>
  <div className={styles.cardPart}><p className={styles.cardHeading}><span><FolderGit2 />Working directories</span><span>1 + 3 worktrees</span></p>
    <span className={styles.cardFolder}><span>ns</span><code>/home/maya/convoy/ns</code></span>
  </div>
</div>;

// A new thread's composer at the frame's bottom, run off its right edge, with the working-directory menu open up from its pill.
export function DirectoryStage() {
  return <div className={styles.stage} aria-hidden inert>
    <div className={styles.stageComposer}>
      <PreviewComposer model={codex} directory={["dev-box", "ns"]} placeholder="Describe a task or ask a question" />
      <div>
        <DirectoryMenu offered={[{ name: "MacBook Pro", mode: "shared", online: true }, { name: "ci-vm", mode: "isolated", online: false }]} />
        <ProfileCard />
      </div>
    </div>
  </div>;
}

// setup-dialog.tsx on a shared environment with Clone from URL chosen and the URL typed in. Split doesn't hide its mock, so this root does.
export function SetupDialog() {
  return <div className={styles.dialogScene} aria-hidden inert>
    <div className={styles.dialog}>
      <X className={styles.close} />
      <div className={styles.title}>Set up Northstar on dev-box</div>
      <div className={styles.field}>
        <span className={styles.label}>Source</span>
        <span className={styles.segments}><span>Empty folder</span><span data-pressed>Clone from URL</span></span>
      </div>
      <div className={styles.field}>
        <span className={styles.label}>Repository URL</span>
        <span className={styles.input} data-focused>https://github.com/northstar/northstar.git</span>
      </div>
      <div className={styles.field}>
        <span className={styles.label}>Project folder<CircleHelp /></span>
        <span className={styles.input}>~/convoy/ns</span>
      </div>
      <span className={styles.advanced}><ChevronRight />Advanced</span>
      <div className={styles.footer}><span className={styles.outlineButton}>Cancel</span><span className={styles.primary}>Set up</span></div>
    </div>
  </div>;
}

// `convoy environment enroll` on the dev box, trimmed to the browser step and the result: apps/cli lib/browser-login.ts and environment/enroll.ts.
const enroll: Shell = [["convoy environment enroll", [
  ["Opening browser to enroll this environment ", ["dim", "(host: dev-box)"]],
  "Environment dev-box enrolled. The service is running; find it in Settings → Environments.",
]]];
export const Enroll = () => <div className={styles.shell}><Terminal session={enroll} /></div>;

// After Set up: dev-box joins the project's working directories with its folder.
export const SetUp = () => <div className={styles.fragment}><div className={styles.menu}><ProfileGroup profile={devBox} /></div></div>;

// The Activity composer on dev-box, about to start NS-142's thread in a new worktree. Drawn wide enough to name the worktree; the cell crops it.
export const StartThread = () => <div className={styles.cropRight}><div className={styles.wideComposer}><PreviewComposer task={task} worktree model={codex} text={firstMessage} directory={["dev-box", "ns"]} /></div></div>;

// worktree-list.tsx in the threads sidebar: dev-box expanded to its checkout and worktrees (by branch), sandbox collapsed.
// retry-backoff is open and hovered, so it shows its trash button and the checkout card beside the sidebar.
const worktreePath = "/home/maya/convoy/ns-worktrees/retry-backoff";
const head = commits[0];
type Cli = { name: string; key: string; path: string; open?: boolean };
const clis: Cli[] = [{ name: "dev-box", key: "ns", path: "/home/maya/convoy/ns", open: true }, { name: "sandbox", key: "northstar-ns", path: "/workspace/northstar-ns" }];
const CliRow = ({ cli }: { cli: Cli }) => <div className={styles.cliRow}>
  <span className={styles.cliToggle}>{cli.open ? <ChevronRight data-open /> : <span className={styles.cliAvatar}>M</span>}</span>
  <span className={styles.cliName}>
    <span className={styles.nameLine}><span>{cli.name}</span><span className={styles.badge} data-key>{cli.key}</span><span className={styles.runtimes}><RuntimeIcon runtime="codex" /><RuntimeIcon runtime="claude-code" /></span></span>
    <small>{cli.path} · northstar/ns</small>
  </span>
</div>;
const CheckoutCard = () => <div className={styles.checkoutCard}>
  <b>retry-backoff</b>
  <div className={styles.cardLines}>
    <span><GitFork /><span>northstar/ns</span></span>
    <span><Folder /><code>{worktreePath}</code></span>
    <span><GitCommitHorizontal /><span><code className={styles.muted}>{head.sha}</code> {head.message}</span></span>
  </div>
  <dl><dt>Worktree of</dt><dd>ns</dd><dt>Last commit</dt><dd>10 Dec 2026, 12:40</dd></dl>
</div>;
const activeThreads = [threads[0], threads[1], threads[2]];
export function Checkouts() {
  return <div className={styles.checkouts} aria-hidden inert>
    <div className={styles.threadSidebar}>
      <div className={styles.newThread}><Plus /><span>New thread</span><kbd>N</kbd></div>
      <p className={styles.sideHeading}>Connected CLIs</p>
      <CliRow cli={clis[0]} />
      <span className={styles.checkout} data-depth="0"><Laptop /><span>ns</span></span>
      {["dedupe-keys", "filter-urls", "retry-backoff"].map(branch => <span key={branch} className={styles.checkout} data-depth="1" data-open={branch === "retry-backoff" || undefined}>
        <GitBranch /><span>{branch}</span>{branch === "retry-backoff" && <><Trash2 className={styles.end} /><CheckoutCard /></>}
      </span>)}
      <CliRow cli={clis[1]} />
      <p className={styles.sideHeading}>Active</p>
      {activeThreads.map(thread => <span key={thread.id} className={styles.threadRow}><span className={styles.muted}>{thread.id}</span><span>{thread.title}</span><small>{thread.age}</small><RuntimeIcon runtime="codex" /></span>)}
    </div>
  </div>;
}

// worktree-changes-view.tsx on retry-backoff: header, the Changes | History toolbar with Uncommitted pressed, the patch's files and the Files tree.
// Files come in git's patch order, so the test sorts first.
const [retryFile, retryTestFile] = chapters[0].files;
const patch = [retryTestFile, retryFile];
const tally = (lines: string[], sign: string) => lines.filter(line => line[0] === sign).length;
const added = patch.reduce((sum, file) => sum + tally(file.lines, "+"), 0), removed = patch.reduce((sum, file) => sum + tally(file.lines, "-"), 0);
const Counts = ({ add, del }: { add: number; del: number }) => <span className={styles.counts}><i data-add>+{add}</i><i data-del>-{del}</i></span>;
const Ts = () => <span className={styles.tsIcon}>TS</span>;
function PatchSection({ path, lines }: { path: string; lines: string[] }) {
  const slash = path.lastIndexOf("/") + 1;
  let line = 1;
  return <section className={styles.patchFile}>
    <div className={styles.patchHead}><ChevronDown /><span className={styles.patchPath}><span>{path.slice(0, slash)}</span><b>{path.slice(slash)}</b></span>
      <Counts add={tally(lines, "+")} del={tally(lines, "-")} /><FileText /><Download /><RotateCcw /></div>
    <pre>{lines.map((text, i) => {
      const number = text[0] === "-" ? "" : line++;
      return <span key={i} className={styles.diffLine} data-kind={text[0] === "+" ? "add" : text[0] === "-" ? "del" : undefined}><i>{number}</i>{text.slice(1) || " "}</span>;
    })}</pre>
  </section>;
}
export function ChangesStage() {
  return <div className={styles.changes} data-shrink>
    <header className={styles.changesHead}><b>retry-backoff</b><span className={styles.end}><RefreshCw />Refresh</span><MoreHorizontal /></header>
    <div className={styles.changesBar}>
      <span className={styles.tab} data-active>Changes<small>{patch.length}</small></span><span className={styles.tab}>History</span>
      <code className={styles.changesPath}>{worktreePath}</code>
      <span className={styles.fileCount}>{patch.length} files <Counts add={added} del={removed} /></span>
      <span className={styles.revertAll}><RotateCcw />Revert all</span>
      <span className={styles.toggles}><span className={styles.scope}><span data-pressed>Uncommitted</span><span>vs main</span></span><ChevronsDownUp /><Columns2 /><WrapText /><PanelRight data-on /></span>
    </div>
    <div className={styles.changesPanes}>
      <div>{patch.map(file => <PatchSection key={file.path} path={file.path} lines={file.lines} />)}</div>
      <aside className={styles.filesPane}>
        <p className={styles.filesHead}>Files<X /></p>
        <span className={styles.treeRow}><ChevronDown /><Folder /><span>convex/webhooks</span><Counts add={added} del={removed} /></span>
        {patch.map(file => <span key={file.path} className={styles.treeRow} data-file><Ts /><span>{file.path.split("/").pop()}</span><Counts add={tally(file.lines, "+")} del={tally(file.lines, "-")} /></span>)}
      </aside>
    </div>
  </div>;
}

// worktree-history.tsx in one pane, Graph on All: main's lane (blue) and retry-backoff's (amber) meet where the branch left main.
// Five rows fit the 340px cell with the toolbar.
// Each row is commit-graph.tsx's GraphCell drawn by hand: 52px rows, lanes 14px apart from 8px in.
type GraphCommit = { subject: string; author: string; age: string; sha: string; refs?: string[]; lane: 0 | 1; from: number[]; down: number[]; pass?: number[]; head?: boolean };
const history: GraphCommit[] = [
  { subject: "fix: debounce the delivery search", author: "Priya Shah", age: "25m", sha: "b81e03d", refs: ["main", "origin/main"], lane: 0, from: [], down: [0] },
  ...commits.map((commit, i): GraphCommit => ({ subject: commit.message, author: "Maya Chen", age: commit.ago.split(" ")[0] + "h", sha: commit.sha, refs: i === 0 ? ["HEAD -> retry-backoff"] : undefined, lane: 1, from: i === 0 ? [] : [1], down: [1], pass: [0], head: i === 0 })),
  { subject: "feat: keep delivery filters in the URL", author: "Priya Shah", age: "1d", sha: "7e1c0aa", lane: 0, from: [0, 1], down: [0] },
];
const laneX = (lane: number) => 8 + lane * 14;
const edge = (x1: number, y1: number, x2: number, y2: number) => x1 === x2 ? `M ${x1} ${y1} L ${x2} ${y2}` : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
function GraphCell({ commit }: { commit: GraphCommit }) {
  const x = laneX(commit.lane), paths = [
    ...(commit.pass ?? []).map(lane => ({ lane, d: edge(laneX(lane), 0, laneX(lane), 52) })),
    ...commit.from.map(lane => ({ lane, d: edge(laneX(lane), 0, x, 26) })),
    ...commit.down.map(lane => ({ lane, d: edge(x, 26, laneX(lane), 52) })),
  ];
  return <svg data-graph width={30} height={52} viewBox="0 0 30 52">
    {paths.map((path, i) => <path key={i} d={path.d} fill="none" strokeWidth={1.5} data-lane={path.lane} />)}
    <circle cx={x} cy={26} r={4} strokeWidth={1.5} data-lane={commit.lane} data-head={commit.head || undefined} />
  </svg>;
}
export function HistoryGraph() {
  return <div className={`${styles.fragment} ${styles.history}`}>
    <div className={styles.changesBar}>
      <span className={styles.tab}>Changes<small>{patch.length}</small></span><span className={styles.tab} data-active>History</span>
      <span className={styles.toggles}><span className={styles.scope}><span>This branch</span><span data-pressed>All</span></span><span className={styles.layout}><List /><GitGraph data-on /></span></span>
    </div>
    {history.map(commit => <div key={commit.sha} className={styles.commitRow} data-selected={commit.head || undefined}>
      <GraphCell commit={commit} />
      <span className={styles.commitText}>
        <span>{commit.subject}</span>
        <small><span>{commit.author}</span>·<span>{commit.age}</span><code>{commit.sha}</code>{commit.refs?.map(ref => <span key={ref} className={styles.ref} data-head={ref.startsWith("HEAD -> ") || undefined} data-remote={ref.startsWith("origin/") || undefined}>{ref.replace("HEAD -> ", "")}</span>)}</small>
      </span>
    </div>)}
  </div>;
}

// tui/environments/app.tsx: Add environment · managed Docker with Isolated chosen and Internet access restricted.
const tuiCopy = {
  isolated: "Isolated: a separate Linux account, sandbox and home per project. Log in per project. Needed when projects must not see each other.",
};
const Radio = ({ on, children }: { on: boolean; children: string }) => <span>{on ? "(●)" : "( )"} {children}</span>;
export function ModeForm() {
  return <div className={`${styles.tui} ${styles.form}`} aria-hidden inert>
    <b>Add environment · managed Docker</b>
    <span>Environment name</span>
    <span>  <i>[ review ]</i></span>
    <span className={styles.accent}>Project separation</span>
    <span>&gt; <Radio on={false}>Shared</Radio>  <Radio on>Isolated</Radio></span>
    <span className={styles.muted}>{tuiCopy.isolated}</span>
    <span>Internet access</span>
    <span>  <Radio on={false}>Unrestricted</Radio>  <Radio on>Restricted</Radio></span>
    <span className={styles.muted}>Only built-in and extra allowed destinations.</span>
    <span className={styles.muted}>Advanced network settings: add your Convex backend below.</span>
    <span>Allowed Convex deployment slug (optional)</span>
    <span>  <i>[   ]</i></span>
    <span>Extra allowed domains, comma-separated (optional)</span>
    <span>  <i>[ staging.northstar.dev ]</i></span>
    <span className={styles.accent}>  [ Cancel ]    [ Review ]</span>
    <span className={styles.muted}>Tab/↑/↓ focus · ←/→ choose · Enter activate · Esc close</span>
  </div>;
}

// A thread on dev-box still running after the laptop that started it went to sleep. Its title names the worktree entry, its branch (worktrees.ts); a bar this narrow shows only the name.
export const LongRun = () => <div className={styles.fragment} data-wide>
  <div className={styles.messages}>
    <div className={styles.user}>Run the full delivery suite against staging and fix what fails.</div>
    <div className={styles.working}><Loader2 className={styles.spinner} /><span>Working</span></div>
  </div>
  <PreviewComposer model={codex} worktree="retry-backoff" directory={["dev-box", "retry-backoff"]} running />
</div>;

// On the laptop: `convoy run` makes an isolated container whose network defaults to strict, so --deployment lets the backend through
// (enroll --env doesn't). Build output and the status JSON trimmed. enroll --env names it <host>/<name> (enroll.ts).
const review: Shell = [
  ["convoy run --env review --mode isolated --deployment brave-otter-512 --no-attach", [
    // Non-breaking hyphens keep the flag whole on a phone.
    "Environment review ready. Use project add \u2011\u2011target review.",
    "Environment review is not enrolled. To offer it in every project, run convoy environment enroll \u2011\u2011env review.",
  ]],
  ["convoy environment enroll --env review", ["Environment maya-mbp/review enrolled. Find it in Settings → Environments."]],
];
export const UntrustedRepo = () => <div className={styles.shell}><Terminal session={review} /></div>;

// base-ref-selector.tsx: "Start in" lists the repo's worktrees, one per running agent, each with its remove button, above New worktree.
export function Worktrees() {
  const item = (icon: ReactNode, label: string, end?: ReactNode, checked = false) => <span className={styles.item} data-focused={checked || undefined}>{icon}<span>{label}</span>
    {(end || checked) && <span className={styles.rowEnd}>{end}{checked && <Check className={styles.check} />}</span>}</span>;
  const remove = <Trash2 className={styles.remove} />;
  return <div className={styles.fragment}>
    <div className={`${styles.menu} ${styles.startIn}`}>
      <p className={styles.heading}>Start in</p>
      {item(<Laptop />, "Work locally", <span className={styles.badge} data-key>main</span>)}
      {item(<FolderGit2 />, "retry-backoff", remove, true)}
      {item(<FolderGit2 />, "dedupe-keys", remove)}
      {item(<FolderGit2 />, "filter-urls", remove)}
      {item(<Plus />, "New worktree")}
    </div>
    <span className={styles.pill}><FolderGit2 />Worktree<ChevronDown /></span>
  </div>;
}

// tui/app.tsx on the laptop, Runs focused: Local (unchecked, so ○), the review container, and the dev box over SSH, expanded.
// Rows are text: the sidebar's two-column marker, a blank line before each later environment and before the first project.
type SidebarLine = [text: string, end: string, kind?: "environment" | "idle" | "muted"] | null;
const sidebar: SidebarLine[] = [
  ["▸ Local", "unix ○", "environment"], null,
  ["▸ review", "docker ●", "environment"], null,
  ["▾ dev-box", "ssh ●", "environment"],
  ["  Actions", "a"],
  ["  Credentials", "c"],
  ["  + Add project", "+", "muted"], null,
  // A project with an active run swaps its indent for the spinner.
  ["⠋ Northstar (ns)", "●", "idle"],
  ["  Web app (web)", "●"],
];
// rowCells(): title · runtime, then task ref · short thread ID; state symbol and label; time since last activity.
const runs = [
  ["Implement retries", "codex", "NS-142 · k57a3f2c", "●", "streaming", "4s ago", "running"],
  ["Run the delivery suite against staging", "codex", "NS-150 · k57c1e77", "●", "streaming", "38s ago", "running"],
  ["Review retry handling", "claude-code", "NS-142 · k5719bd0", "?", "needs input", "6m 12s ago", "warning"],
  ["Keep delivery filters in the URL", "codex", "NS-136 · k57e40a9", "✓", "completed", "1h 04m ago", "success"],
  ["Dedupe webhook deliveries", "codex", "NS-139 · k57b8d21", "✓", "completed", "2h 31m ago", "success"],
  ["Fix the flaky export test", "claude-code", "NS-131 · k571f0c3", "!", "failed", "1d 3h ago", "danger"],
] as const;
const hints = [["[Enter]", "open"], ["[n/p]", "page"], ["[Esc]", "sidebar"], ["[↑/↓]", "select"], ["[m]", "select text"], ["[?]", "keys"], ["[q]", "detach"]];
const glyph = (end: string) => /[●○]$/.test(end) ? <>{end.slice(0, -1)}<span className={end.endsWith("●") ? styles.ok : styles.muted}>{end.slice(-1)}</span></> : end;
export function TuiStage() {
  return <div className={`${styles.tui} ${styles.tuiStage}`} data-fit>
    <div className={styles.tuiHeader}><b className={styles.accent}>convoy</b><span>dev-box / ssh</span><span className={styles.muted}>client 0.207.2 · service 0.207.2</span></div>
    <div className={styles.tuiBody}>
      <div className={styles.sidebar}>
        <span className={styles.muted}>  ENVIRONMENTS</span>
        <span className={styles.muted}>  + Add environment</span>
        <span> </span>
        {sidebar.map((line, i) => line ? <span key={line[0]} className={styles.sidebarRow} data-kind={line[2]}>
          <span>{line[2] === "idle" ? "›" : " "} {line[0]}</span><span className={line[2] === "idle" ? undefined : styles.muted}>{glyph(line[1])} </span>
        </span> : <span key={i}> </span>)}
      </div>
      <div className={styles.main}>
        <span className={styles.tabs}><span data-selected> [r] Runs </span><span className={styles.accent}> [a] Actions </span><span className={styles.muted}>dev-box / ns</span></span>
        <span className={styles.runsHead}><b>Runs</b><span className={styles.muted}>ns · page 1</span><span className={`${styles.muted} ${styles.end}`}>{runs.length} threads on page</span></span>
        <span className={styles.muted}>[c] Cancel selected run · Enter logs</span>
        <span className={`${styles.runRow} ${styles.muted}`}><span>THREAD / TASK</span><span>STATE</span><span>UPDATED</span></span>
        {runs.map(([title, runtime, meta, symbol, label, time, tone], i) => <span key={title} className={styles.runRow} data-selected={i === 0 || undefined}>
          <span><span>{i === 0 ? "›" : " "} {title}<span className={styles.muted}> · {runtime}</span></span><span className={styles.muted}>  {meta}</span></span>
          <span className={styles[tone]}>{symbol} {label}</span><span className={styles.muted}>{time}</span>
        </span>)}
        <span className={styles.hints}>{hints.map(([key, label]) => <span key={key}><span className={styles.accent}>{key}</span> {label}</span>)}</span>
      </div>
    </div>
    <div className={styles.status}><span><span className={styles.ok}>●</span> connected</span><span>dev-box · ssh   2 observed active   page updated 2:41:07 PM</span></div>
  </div>;
}

// The commands behind each step, with their --help descriptions (project add has none, so it takes its group's): apps/cli commands.
const commands: [string, string][] = [
  ["environment enroll", "Enroll this machine, or a managed environment with --env, so it is offered in every project"],
  ["run --env <name>", "Provision a local environment, start its service and attach"],
  ["project add <path>", "Register projects for the background service"],
  ["remote add <name> --host <destination>", "Save an SSH target after checking its Convoy installation"],
  ["tui", "Browse existing service connections and runs in an interactive terminal"],
];
export const CliCommands = () => <div className={styles.help}>
  <dl>{commands.map(([name, description]) => <div key={name}><dt>convoy {name}</dt><dd>{description}</dd></div>)}</dl>
</div>;

// Team environments (OS-2648, not shipped): three teammates' threads on one isolated team machine, each in its own worktree. A diagram, not a screen.
const metrics = tasks.find(item => item.id === "NS-134")!;
const teamRuns = [
  { person: projectPeople[1], task: { ...task }, branch: "retry-backoff", runtime: "Codex" },
  { person: projectPeople[2], task: { id: threads[2].id, title: threads[2].title, icon: Sparkles, color: "#22c55e" }, branch: "url-filters", runtime: "Claude Code" },
  { person: projectPeople[3], task: { id: metrics.id, title: metrics.title, icon: Sparkles, color: "#22c55e" }, branch: "retry-metrics", runtime: "Codex" },
];
export function TeamDiagram() {
  return <div className={styles.team} aria-hidden inert>
    <div className={styles.teamGrid}>
      <div className={styles.senders}>{teamRuns.map(({ person, task: { id, title, icon: Icon, color } }) => <div key={id} className={styles.sender}>
        <span className={styles.avatar}>{person[0]}</span>
        <span><small>{person}</small><span className={styles.thread} style={{ borderColor: color }}><Icon style={{ color }} /><b>{id}</b><span>{title}</span></span></span>
      </div>)}</div>
      <span className={styles.trunk} />
      <div className={styles.machine} data-machine>
        <div className={styles.machineHead}><Server /><b>build-01</b><Dot online /><span className={styles.end} /><span className={styles.teamBadge}>Team environment</span><ModeBadge mode="isolated" /></div>
        <div className={styles.sandbox}>
          <p className={styles.sandboxHead}>Northstar<span>sandbox</span></p>
          {teamRuns.map(run => <div key={run.branch} className={styles.run}><Loader2 /><b>{run.task.id}</b><code><GitBranch />{run.branch}</code><span className={styles.end}>{run.runtime}</span></div>)}
          <small>Each thread gets a worktree from a fresh fetch</small>
        </div>
        <div className={styles.sandbox}><p className={styles.sandboxHead}>Web app<span>sandbox</span></p></div>
      </div>
    </div>
  </div>;
}
