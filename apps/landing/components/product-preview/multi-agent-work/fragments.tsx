import type { ReactNode } from "react";
import { Bug, Check, ChevronDown, CornerDownLeft, FileDiff, Hand, ListTodo, LoaderCircle, MoreHorizontal, PanelRightClose, PanelRightOpen, Plug, Plus, SquareTerminal, Terminal, Workflow, Wrench, X, Zap } from "lucide-react";
import { threads } from "../fixtures";
import { PreviewComposer } from "../preview-composer";
import { RuntimeIcon, type PreviewRuntime } from "../runtime-icons";
import wf from "../workflow-preview.module.css";
import styles from "./fragments.module.css";

// Crops for the Multi-agent work page. Sources are named per crop.
// One story: on NS-142 a coordinator thread on Opus 5.5 starts an implementer (Opus 5.5), a reviewer (Fable 5.2) and a
// tester (Codex), then the same routine saved as the "Ship a task" workflow.
const task = { id: threads[0].id, title: threads[0].title, icon: Bug, color: "#ef4444" };
const opus = { runtime: "claude-code", label: "Opus 5.5" } as const;
const workflow = { name: "Ship a task", color: "#14b8a6" };
const branch = "retry-backoff";
const firstMessage = "Implement the retry plan on NS-142 in a new thread on Opus 5.5. When it's done, start a reviewer on Fable 5.2 and send its review back to the implementer. Start a Codex thread to test the retry limits.";
const review = "Two issues: the backoff has no jitter, and the attempt count resets when the worker restarts.";

// Transcript pieces: message.tsx bubbles, mcp-tool-part.tsx (Plug, formatMcpToolTitle, the server badge),
// message-sent-by-badge.tsx (the foreign tint and CornerDownLeft) and the streaming spinner.
const User = ({ children }: { children: ReactNode }) => <div className={styles.user}>{children}</div>;
function Foreign({ age, children }: { age: string; children: ReactNode }) {
  return <div className={styles.sent} data-sent-by>
    <div className={`${styles.user} ${styles.foreign}`}>{children}</div>
    <div className={styles.footer}><span>{age}</span><span role="img" aria-label="Sent by another thread's agent"><CornerDownLeft /></span></div>
  </div>;
}
const Mcp = ({ tool }: { tool: string }) => <div className={styles.tool}><Plug /><span>{tool}</span><span className={styles.server}>convoy</span></div>;
const Command = ({ command, running = false }: { command: string; running?: boolean }) => <div className={styles.tool}>{running ? <LoaderCircle className={styles.spinner} /> : <SquareTerminal />}<code>{command}</code></div>;
const Worked = ({ time }: { time: string }) => <div className={styles.tool}><Wrench /><span>Worked for {time}</span></div>;
const Working = () => <div className={styles.working}><LoaderCircle className={styles.spinner} /><span>Working</span></div>;

// thread-header.tsx: the task ref and the thread title.
const Header = ({ title }: { title: string }) => <header className={styles.header}><Bug className={styles.bug} /><span className={styles.ref}>{task.id}</span><h3>{title}</h3><MoreHorizontal className={styles.end} /></header>;

// Labels from lib/threads/status-meta.ts; glyphs from thread-status-indicator.tsx: a spinner, an amber dot, a muted check.
type Status = "Working" | "Waiting" | "Done";
const StatusMark = ({ status }: { status: Status }) => <span className={styles.status} data-status={status}>{status === "Working" ? <LoaderCircle className={styles.spinner} /> : status === "Done" ? <Check /> : <span className={styles.dot} />}{status}</span>;

// The coordinator and the three threads it started: product UI on the left, joined to the children by drawn lines.
type Child = { title: string; runtime: PreviewRuntime; name: string; model: string; status: Status; note: string };
const children: Child[] = [
  { title: "Implement retries", runtime: "claude-code", name: "Claude Code", model: "Opus 5.5", status: "Working", note: "Adding jitter to the backoff" },
  { title: "Review retry handling", runtime: "claude-code", name: "Claude Code", model: "Fable 5.2", status: "Done", note: "Sent the review: 2 issues" },
  { title: "Test retry limits", runtime: "codex", name: "Codex", model: "GPT-6.2 Astra", status: "Waiting", note: "Asks to run the load test" },
];
export function TeamDiagram() {
  return <figure className={styles.diagram} data-diagram><div className={styles.layout}>
    <section className={styles.coordinator} aria-label="Coordinator thread" data-coordinator>
      <Header title="Ship retries" />
      <div className={styles.messages}>
        <User>{firstMessage}</User>
        <div className={styles.tools}><Mcp tool="Create thread" /><Mcp tool="Create thread" /><Mcp tool="Create thread" /></div>
        <p>Opus 5.5 is implementing, GPT-6.2 Astra is testing the retry limits, and Fable 5.2 reviewed the diff.</p>
        <Foreign age="2m">{review}</Foreign>
        <Mcp tool="Send thread message" />
        <p>Sent the review to Implement retries. It&apos;s fixing both now.</p>
      </div>
    </section>
    <span className={styles.trunk} aria-hidden />
    <ul className={styles.children} aria-label="Threads it started">
      {children.map(child => <li key={child.title} className={styles.child} data-child>
        <span className={styles.childHead}><b>{child.title}</b><StatusMark status={child.status} /></span>
        <span className={styles.childModel}><RuntimeIcon runtime={child.runtime} />{child.name} · {child.model}</span>
        <span className={styles.childNote}>{child.note}</span>
      </li>)}
    </ul>
  </div></figure>;
}

// thread-tab-strip.tsx: the status glyph in the tab's left padding, the task ref when the thread has one, the selected tab
// underlined, then "New thread in group". Tabs that don't fit go whole behind a chevron in the last visible tab, so
// `visible` and `narrow` (below 480px) say how many show.
type Tab = { title: string; task?: boolean; status?: "working" | "waiting" };
function Tabs({ tabs, selected, visible = tabs.length, narrow = visible }: { tabs: Tab[]; selected: number; visible?: number; narrow?: number }) {
  const more = (at: "wide" | "narrow") => <span className={styles.more} data-more={at}><ChevronDown /></span>;
  return <div className={styles.tabs}>
    <div className={styles.tabList} data-tab-strip data-count={tabs.length}>
      {tabs.slice(0, visible).map((tab, i) => <span key={tab.title} className={styles.tab} data-tab data-selected={i === selected} data-indicator={tab.status} data-wide-tab={i >= narrow || undefined}>
        {tab.status && <span className={styles.indicator}>{tab.status === "working" ? <LoaderCircle className={styles.spinner} /> : <span className={styles.dot} />}</span>}
        {tab.task && <span className={styles.tabRef}><Bug />{task.id}</span>}<span className={styles.tabTitle}>{tab.title}</span>
        {i === visible - 1 && visible < tabs.length && more("wide")}{i === narrow - 1 && narrow < visible && more("narrow")}
      </span>)}
      <span className={styles.newTab}><Plus /></span>
    </div>
  </div>;
}
// The coordinator has NS-142 attached; the threads it starts don't, since create_thread doesn't inherit the task.
const coordinatorTab: Tab = { title: "Ship retries", task: true, status: "working" };

// The coordinator's group: every thread it started is a tab beside it.
export function GroupTabs() {
  return <div className={`${styles.fragment} ${styles.frame}`}>
    <Tabs tabs={[coordinatorTab, ...["Implement retries", "Review retry handling", "Test retry limits"].map(title => ({ title, status: "working" as const }))]} selected={0} visible={2} narrow={1} />
    <div className={styles.messages}><Mcp tool="Create thread" /><Mcp tool="Create thread" /><Mcp tool="Create thread" /><Working /></div>
  </div>;
}

// The implementer's thread: the review the coordinator forwarded, tinted and badged.
export function AgentMessage() {
  return <div className={`${styles.fragment} ${styles.messages} ${styles.bare}`}>
    <Foreign age="1m">Review from Fable 5.2: {review.charAt(0).toLowerCase() + review.slice(1)} Fix both and rerun the delivery tests.</Foreign>
    <p>I&apos;ll add jitter to the backoff and keep the attempt count on the delivery record.</p>
    <Working />
  </div>;
}

// new-thread-composer-view.tsx: the "New thread" header and empty state, then the composer with NS-142 attached and the brief typed.
export function NewThread() {
  return <div className={styles.newThread} aria-hidden inert>
    <header className={styles.header}><b>New thread</b><PanelRightOpen className={styles.end} /></header>
    <div className={styles.empty}><b>New thread</b><p>Send a message to start a conversation through your CLI.</p></div>
    <div className={styles.composerWrap}><PreviewComposer task={task} model={opus} text={<>{firstMessage}</>} /></div>
  </div>;
}

// The review pair as a zigzag: each block is a crop of one thread, and each arrow is a send_thread_message call, from
// its tool row to the badged message it put in the other thread. A thread can't message itself, so the reviewer
// compacts the implementer, not itself (mcp-server.md#send_thread_message).
const Call = ({ why }: { why: string }) => <div className={styles.tool} data-call><Plug /><span>Send thread message</span><span className={styles.server}>convoy</span>
  <span className={styles.link} data-loop-link><span>{why}</span><i className={styles.head} /></span>
</div>;
const diff = "git diff main...retry-backoff";
const blocks: { title: string; model: string; children: ReactNode }[] = [
  { title: "Implement retries", model: "Opus 5.5", children: <>
    <Worked time="3m 40s" />
    <p>Retries now back off exponentially, up to five attempts. All 18 delivery tests pass.</p>
    <Call why="Asks for a review" />
  </> },
  { title: "Review retry handling", model: "Fable 5.2", children: <>
    <Foreign age="4m">Review the diff on retry-backoff against the plan on NS-142, and send your findings straight to me.</Foreign>
    <Command command={diff} />
    <p>Two issues the tests miss. The attempt count lives in memory, so a worker restart resets it, and no test restarts the worker. The backoff has no jitter, so failed deliveries all retry at once.</p>
    <Mcp tool="Get thread" />
    <p>Implement retries has used 91% of its context, so I&apos;ll send <code>/compact</code> first.</p>
    <div className={styles.tools}><Mcp tool="Send thread message" /><Call why="Sends its findings" /></div>
  </> },
  { title: "Implement retries", model: "Opus 5.5", children: <>
    <Foreign age="2m">Two issues the tests miss: the attempt count resets when the worker restarts, and the backoff has no jitter. Fix both, then ask me to look again.</Foreign>
    <Worked time="2m 15s" />
    <p>Added jitter and moved the attempt count onto the delivery record, with a test that restarts the worker. All 19 pass.</p>
    <Call why="Asks for a re-review" />
  </> },
  { title: "Review retry handling", model: "Fable 5.2", children: <>
    <Foreign age="1m">Fixed both, and added a restart test. Please check the diff again.</Foreign>
    <Command command={diff} />
    <p>No issues this round. Both fixes hold, and the restart test covers the reset.</p>
  </> },
];
export function ReviewLoop() {
  return <figure className={`${styles.diagram} ${styles.loop}`} data-diagram><ol>
    {blocks.map((block, i) => <li key={i} className={styles.block} data-loop-block>
      <span className={styles.blockHead}><b>{block.title}</b><span className={styles.childModel} data-model><RuntimeIcon runtime="claude-code" />{block.model}</span></span>
      <div className={`${styles.messages} ${styles.blockBody}`} data-loop-body>{block.children}</div>
    </li>)}
  </ol></figure>;
}

// workflow-grid.tsx with workflow-preview's styles: a prompt card shows pills only for its overrides, a named wait and
// bash step its name, an unnamed bash step its script.
const Prompt = ({ children, runtime, pill, wide }: { children: ReactNode; runtime?: [PreviewRuntime, string]; pill?: string; wide?: boolean }) => <div className={wf.card} data-workflow-card="prompt" data-wide-only={wide || undefined}>
  <div className={wf.cardBody}><h4>{children}</h4>
    {(runtime || pill) && <div className={wf.pills}>{runtime && <span className={wf.runtime}><RuntimeIcon runtime={runtime[0]} /><span>{runtime[1]}</span></span>}{pill && <span className={wf.pill}>{pill}</span>}</div>}
  </div>
</div>;
const Wait = ({ children }: { children: string }) => <div className={`${wf.card} ${wf.wait}`} data-workflow-card="wait"><Hand /><span>{children}</span></div>;
const Bash = ({ script, report }: { script: string; report: string }) => <div className={`${wf.card} ${wf.bash}`} data-workflow-card="bash">
  <div className={wf.cardBody}><div className={wf.script}><Terminal /><code>{script}</code></div><div className={wf.pills}><span className={wf.bashPill}>Timeout: 10m</span><span className={wf.bashPill}>{report}</span></div></div>
</div>;
const stages: { name: string; engineering?: ReactNode; review?: ReactNode }[] = [
  { name: "Plan", engineering: <><Prompt pill="Plan">Write an implementation plan for the attached task and save it as an artifact.</Prompt><Wait>Approve the plan</Wait></> },
  { name: "Implement", engineering: <Prompt>Build the approved plan and add a test for each change.</Prompt> },
  { name: "Verify", engineering: <Bash script="pnpm test:once" report="Report on failure" />, review: <><Prompt runtime={["claude-code", "Fable 5.2"]}>Review only signature checks and error handling in src/webhooks/.</Prompt><Prompt runtime={["codex", "GPT-6.2 Astra"]} wide>Review only retry limits and idempotency in src/workers/.</Prompt></> },
];
export function WorkflowStage() {
  return <div className={`${wf.scene} ${styles.grid}`} data-fit>
    <div className={wf.grid} role="table" aria-label="Ship a task workflow">
      <div className={wf.row} role="row">
        <div className={`${wf.header} ${wf.stage}`} role="columnheader">Stage</div>
        <div className={wf.header} role="columnheader"><span className={`${wf.laneName} ${styles.laneName}`}>Engineering</span><span className={`${wf.selector} ${styles.laneSelector}`}><RuntimeIcon runtime="claude-code" /><span>Opus 5.5</span><ChevronDown /></span></div>
        <div className={wf.header} role="columnheader"><span className={`${wf.laneName} ${styles.laneName}`}>Review</span><span className={`${wf.selector} ${styles.laneSelector}`}><Zap /><span>Parallel</span><ChevronDown /></span></div>
        <span className={`${wf.header} ${styles.filler}`} />
      </div>
      {stages.map((stage, i) => <div key={stage.name} className={`${wf.row} ${i % 2 ? wf.alternate : ""}`} role="row">
        <div className={`${wf.stage} ${wf.stageName}`} role="rowheader">{stage.name}</div>
        <div className={wf.cell} role="cell">{stage.engineering}</div>
        <div className={wf.cell} role="cell">{stage.review}</div>
      </div>)}
    </div>
  </div>;
}

// The Threads page composer with the workflow armed, NS-142 attached and the first lane's first prompt edited for this run.
export const StartRun = () => <div className={styles.fragment}><PreviewComposer task={task} model={opus} mode="Plan" workflow={workflow} text="Write an implementation plan for NS-142 and save it as an artifact. Keep the delivery ID stable across attempts." /></div>;

// A run's lane threads, in the group's tabs view: lane titles follow laneThreadTitle (Workflow — Lane — Step), with the
// step's name. Lane threads start lazily, so at the Plan stage's wait only the Engineering thread exists, parked Waiting.
const laneTabs = ["Ship a task — Engineering", "Ship a task — Review — Review webhooks", "Ship a task — Review — Review retries"];
function LaneThread({ selected = 0, lanes = 3, card, running = false, children: body }: { selected?: number; lanes?: number; card?: ReactNode; running?: boolean; children: ReactNode }) {
  const tabs = laneTabs.slice(0, lanes).map((title): Tab => ({ title, task: true, status: lanes === 1 ? "waiting" : "working" }));
  return <div className={styles.laneFrame}><div className={styles.lane}>
    <Tabs tabs={tabs} selected={selected} narrow={1} />
    <div className={styles.transcript}><div className={styles.width}>{body}</div></div>
    {card}
    <PreviewComposer model={selected === 1 ? { runtime: "claude-code", label: "Fable 5.2" } : opus} worktree={branch} running={running} />
  </div></div>;
}

// A bash step in the Engineering lane: the script request (info tint, mono, Terminal), then the report the agent answers
// (scriptReport in lifecycle.ts). The report's script block is cropped; its output tail stays.
export const BashStep = () => <LaneThread running>
  <p data-wide-only>Built the plan: jitter on the backoff, and the attempt count stored on the delivery record.</p>
  <div className={`${styles.user} ${styles.script}`} data-script-request><Terminal /><span>pnpm test:once</span></div>
  <div className={styles.user}><p>Workflow script &quot;Bash script&quot; exited with code 1.</p><pre className={styles.output}>{`✗ src/workers/deliver-webhook.test.ts (12)
  × keeps the attempt count after a restart
Tests  1 failed | 17 passed (18)`}</pre></div>
  <p>The worker still reads the count from memory on start. I&apos;ll load it from the delivery record.</p>
  <Command command="pnpm test:once" running />
  <Working />
</LaneThread>;

// A wait step: workflow-wait-card.tsx above the idle lane thread's composer.
export const WaitStep = () => <LaneThread lanes={1} card={<div className={styles.cardWrap}><div className={styles.waitCard}>
  <p className={styles.waitTitle}><Hand />Approve the plan</p>
  <p className={styles.waitText}>The workflow is waiting for you. Send messages to keep working in this thread, or approve to continue the run.</p>
  <span className={styles.approve}><Check />Approve</span>
</div></div>}>
  <User>Write an implementation plan for NS-142 and save it as an artifact. Keep the delivery ID stable across attempts.</User>
  <Worked time="1m 52s" />
  <p data-wide-only>Saved the plan to NS-142. Retry timeouts and 5xx responses with exponential backoff and jitter, keep the delivery ID across attempts, and store the attempt count on the delivery record.</p>
</LaneThread>;

// A Parallel lane: each review step is a fresh thread, and the prompts split the checkout by area.
export const ParallelLane = () => <LaneThread selected={1} running>
  <User>Review only signature checks and error handling in src/webhooks/.</User>
  <p>I&apos;ll read the signature verification and the error paths in src/webhooks/ against the plan on NS-142.</p>
  <Command command='rg "verifySignature" src/webhooks' />
  <Working />
</LaneThread>;

// workflow-run-panel.tsx in the sidebar's Workflow tab (ThreadSidebarTabBar): the toolbar row with name, version, status
// (destructive badge for Needs attention) and Cancel run, then every stage's steps. The prompt steps are named, so the run
// lists them by name (stepTitle in naming.ts); the grid still shows their prompts.
type Step = { title: string; status: "completed" | "running" | "waiting" | "failed" | "pending"; lane: string; model?: [PreviewRuntime, string] };
const StepGlyph = ({ status }: { status: Step["status"] }) => status === "running" ? <LoaderCircle className={styles.spinner} /> : status === "completed" ? <Check /> : status === "waiting" ? <Hand className={styles.amber} /> : <span className={styles.stepDot} data-failed={status === "failed" || undefined} />;
// The crop is top-aligned and fades out at the cell's height, so the last Verify rows may fall below it.
function RunPanel({ stages: runStages, status = "Running", tabs = false }: { stages: [string, Step[]][]; status?: string; tabs?: boolean }) {
  return <div className={`${styles.fragment} ${styles.frame} ${styles.panel}`}>
    {tabs && <div className={`${styles.tabs} ${styles.sideTabs}`}>
      <div className={styles.tabList}>{([["Changes", FileDiff], ["Tasks", ListTodo], ["Workflow", Workflow]] as const).map(([label, Icon]) => <span key={label} className={styles.tab} data-selected={label === "Workflow"}><Icon /><span>{label}</span></span>)}</div>
      <PanelRightClose />
    </div>}
    <div className={styles.panelHead}><b>Ship a task</b><small className={styles.version}>v3</small><span className={styles.badge} data-attention={status === "Needs attention" || undefined}>{status}</span><span className={styles.cancel}><X /><span>Cancel run</span></span></div>
    <ol>{runStages.map(([name, steps]) => <li key={name}><p data-run-stage>{name}</p><ul>{steps.map(step => <li key={step.title} data-step-status={step.status} className={step.status === "waiting" ? styles.waitRow : undefined}>
      <span className={styles.glyph}><StepGlyph status={step.status} /></span>
      {step.status === "failed" && <><span className={styles.retry}>Retry</span><span className={styles.skip}>Skip</span></>}
      <span className={styles.stepTitle} data-step-title>{step.title}</span>
      <span className={styles.stepMeta}>{step.model && <><RuntimeIcon runtime={step.model[0]} /><span className={styles.stepLane}>{step.model[1]}</span><span className={styles.stepLane}>-</span></>}<span className={styles.stepLane}>{step.lane}</span></span>
    </li>)}</ul></li>)}</ol>
  </div>;
}
const fable: [PreviewRuntime, string] = ["claude-code", "Fable 5.2"], astra: [PreviewRuntime, string] = ["codex", "GPT-6.2 Astra"], opusStep: [PreviewRuntime, string] = ["claude-code", "Opus 5.5"];
const plan: Step[] = [{ title: "Write the plan", status: "completed", lane: "Engineering", model: opusStep }, { title: "Approve the plan", status: "completed", lane: "Engineering" }];
const verify = (status: Step["status"], failed: Step["status"] = status): [string, Step[]] => ["Verify", [{ title: "Bash script", status, lane: "Engineering" }, { title: "Review webhooks", status: failed, lane: "Review", model: fable }, { title: "Review retries", status, lane: "Review", model: astra }]];
// Mid-run, from the Workflow tab of the Engineering lane thread.
export const RunMidway = () => <RunPanel tabs stages={[["Plan", plan], ["Implement", [{ title: "Build the plan", status: "running", lane: "Engineering", model: opusStep }]], verify("pending")]} />;
export const RetryStep = () => <RunPanel status="Needs attention" stages={[["Plan", plan], ["Implement", [{ title: "Build the plan", status: "completed", lane: "Engineering", model: opusStep }]], verify("completed", "failed")]} />;

// WorkflowRunCancelDialog in workflow-run-panel.tsx.
export const CancelDialog = () => <div className={`${styles.fragment} ${styles.dialog}`}>
  <b>Cancel this run?</b>
  <p>Running steps are stopped and nothing further is dispatched. Threads created by the run are kept. A canceled run cannot be resumed.</p>
  <div><span className={styles.outline}>Keep running</span><span className={styles.destructive}>Cancel run</span></div>
</div>;

// Each group's --help, trimmed (apps/cli src/commands/{threads,workflows}), then the thread tools agents get over MCP.
const groups: [group: string, commands: [string, string][]][] = [
  ["threads", [["create", "Create a CLI thread and queue its first message"], ["send", "Queue a message in a CLI thread for its next run"], ["messages", "Read a CLI thread's most recent messages, oldest first"], ["get", "Get a CLI thread, or a thread group's metadata"], ["done", "Mark a settled thread as done and read; rejects running group members"]]],
  ["workflows", [["create", "Create a Workflow from a definition file or another Workflow's draft"], ["validate", "Check that a Workflow's draft (or a definition file) could start a run"], ["start", "Start a Workflow run"]]],
  ["workflows runs", [["get", "Show a run's stages and steps"], ["approve", "Approve a waiting step (a wait step completes; a held bash step runs)"], ["retry", "Retry a failed step"], ["skip", "Skip a failed step so the run moves on"], ["cancel", "Cancel a run and stop its lane threads"]]],
];
const tools = ["create_thread", "send_thread_message", "list_thread_messages", "get_thread", "list_threads", "mark_thread_done"];
export const CliCommands = () => <div className={styles.help} aria-hidden inert>
  {groups.map(([group, commands]) => <div key={group} className={styles.helpGroup}>
    <p><span className={styles.helpHead}>$</span> <span>convoy {group} --help</span></p>
    <dl>{commands.map(([name, description]) => <div key={name}><dt>{name}</dt><dd>{description}</dd></div>)}</dl>
  </div>)}
  <p className={styles.helpHead}>MCP tools</p>
  <ul className={styles.toolList}>{tools.map(tool => <li key={tool}>{tool}</li>)}</ul>
</div>;
