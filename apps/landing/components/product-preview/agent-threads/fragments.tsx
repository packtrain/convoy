import type { ReactNode } from "react";
import { ArrowRightLeft, ArrowUp, ArrowUpRight, Bug, AtSign, Braces, CalendarClock, Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, CircleCheckBig, Copy, CornerDownRight, Eye, FileDiff, FileDown, GitBranch, Laptop, ListEnd, LoaderCircle, MapPin, MessageSquarePlus, MoreHorizontal, MousePointer2, Pencil, PenLine, Pin, Plus, RotateCcw, Send, Share2, ShieldQuestion, SquareTerminal, Terminal as TerminalIcon, TimerReset, Trash2, Undo2, Wrench, X } from "lucide-react";
import { threads } from "../fixtures";
import { Terminal, type Shell } from "../project-organization/fragments";
import { PreviewComposer } from "../preview-composer";
import { RuntimeIcon, type PreviewRuntime } from "../runtime-icons";
import styles from "./fragments.module.css";

// Crops of a thread for the Agent threads page. Sources are named per crop.
// One story: NS-142's "Implement retries" thread on Codex, started in a new worktree with the first message below.
const task = { id: threads[0].id, title: threads[0].title, icon: Bug, color: "#ef4444" };
const firstMessage = "Implement the retry plan on NS-142. Keep the delivery ID stable across attempts and run the delivery tests.";
const codex = { runtime: "codex", label: "GPT-6 Luna" } as const;
// The worktree step 2 creates.
const branch = "retry-backoff";
const files = [["src/workers/", "deliver-webhook.ts", 38, 6], ["src/queues/", "webhooks.ts", 12, 2], ["src/workers/", "deliver-webhook.test.ts", 36, 4]] as const;

// thread-header.tsx: the task ref and the thread title.
function Header({ children, pressed = false }: { children?: ReactNode; pressed?: boolean }) {
  return <header className={styles.header}><Bug className={styles.bug} /><span className={styles.ref}>{task.id}</span><h3>Implement retries</h3>{children}<MoreHorizontal className={`${styles.end} ${pressed ? styles.pressed : ""}`} /></header>;
}
const User = ({ children }: { children: ReactNode }) => <div className={styles.user}>{children}</div>;
// tool-group-part.tsx titles a finished group "Worked for …"; `children` are its rows, expanded.
const Worked = ({ time, children }: { time: string; children?: ReactNode }) => <>
  <div className={styles.toolGroup}><Wrench /><span>Worked for {time}</span>{children ? <ChevronDown /> : <ChevronRight />}</div>
  {children && <div className={styles.toolRows}>{children}</div>}
</>;
// terminal-tool-part.tsx titles a shell call by its command; the spinner stands in for SquareTerminal while it runs.
const Command = ({ command, running = false }: { command: string; running?: boolean }) => <div className={styles.toolGroup}>{running ? <LoaderCircle className={styles.spinner} /> : <SquareTerminal />}<span>{command}</span></div>;
// assistant-cli-thread-message.tsx: the Spinner with shimmer while a reply streams.
const Working = () => <div className={styles.working}><LoaderCircle className={styles.spinner} /><span>Working</span></div>;

// run-changes-card.tsx: "Edited N files", the totals, Undo and Review, one row per file. `hover` shows a row's actions.
function ChangesCard({ hover = false }: { hover?: boolean }) {
  return <div className={styles.changes}>
    <div className={styles.changesHead}>
      <span className={styles.tile}><FileDiff /></span>
      <span className={styles.changesTitle}><b>Edited 3 files</b><small><i className={styles.add}>+86</i> <i className={styles.del}>-12</i></small></span>
      <span className={styles.changesActions}><span className={styles.ghost}>Undo<RotateCcw /></span><span className={styles.outline}>Review</span></span>
    </div>
    <ul>{files.map(([dir, base, add, del], i) => <li key={base} data-hover={hover && i === 0}>
      <span className={styles.path}><span>{dir}</span>{base}</span>
      {hover && i === 0 ? <span className={styles.rowActions}><AtSign /><RotateCcw /></span> : <span className={styles.counts}><i className={styles.add}>+{add}</i><i className={styles.del}>-{del}</i></span>}
    </li>)}</ul>
  </div>;
}

// The phone's thread view mid-run: thread-mobile-back-button.tsx and the streaming reply.
export function PhoneThread() {
  return <div className={styles.phone}>
    <header className={styles.header}><ChevronLeft /><Bug className={styles.bug} /><span className={styles.ref}>{task.id}</span><h3>Implement retries</h3><MoreHorizontal className={styles.end} /></header>
    <div className={styles.messages}>
      <User>{firstMessage}</User>
      <p>I&apos;ll read the plan on NS-142 and the delivery worker, then add the retry policy and its tests.</p>
      <Command command="pnpm test webhooks" running />
      <Working />
    </div>
  </div>;
}

// The thread workspace after a run: the transcript, the reply's Changes card and the composer (thread-view.tsx).
export function ThreadStage() {
  return <div className={`${styles.stage} ${styles.overview}`}>
    <Header />
    <div className={styles.transcript}><div className={styles.width}>
      <User>{firstMessage}</User>
      <p>I&apos;ll read the plan on NS-142 and the delivery worker, then add the retry policy and its tests.</p>
      <Worked time="2m 14s">
        <Command command='rg "deliveryId" src/workers' />
        <Command command="pnpm test webhooks" />
        <Command command="pnpm typecheck" />
      </Worked>
      <p>Failed deliveries now retry timeouts and 5xx responses with exponential backoff, up to five attempts. Each retry keeps the delivery ID, so receivers can drop duplicates. All 18 delivery tests pass.</p>
      <ChangesCard />
      <div className={styles.replyActions}><Copy /><GitBranch /><MoreHorizontal /></div>
    </div></div>
    <PreviewComposer model={codex} worktree={branch} />
  </div>;
}

// The next run streaming, with a message waiting in the queue strip above the composer: message-queue/queued-message-row.tsx.
export function SteerStage() {
  return <div className={`${styles.stage} ${styles.short}`} data-fit>
    <Header />
    <div className={`${styles.transcript} ${styles.bottom}`}><div className={styles.width}>
      <User>Also honor Retry-After on 429 responses.</User>
      <p>I&apos;ll schedule the next attempt from the Retry-After header when a receiver answers 429.</p>
      <Command command="pnpm test webhooks" running />
      <Working />
    </div></div>
    <div className={styles.queue}><ul><li>
      <ListEnd /><span className={styles.queued}>Cap the wait between attempts at 10 minutes.</span>
      <span className={styles.steer}><CornerDownRight /><span>Steer</span></span><Pencil className={styles.icon} /><Trash2 className={styles.icon} />
    </li></ul></div>
    <PreviewComposer model={codex} worktree={branch} running />
  </div>;
}

// A tool approval in Ask to approve mode: interaction-request-cards.tsx, Claude Code's default title.
export function ApprovalCard() {
  return <div className={styles.fragment}>
    <div className={styles.card}>
      <p className={styles.cardTitle}><ShieldQuestion />Claude wants to use Bash</p>
      <pre className={styles.surface}>pnpm test webhooks</pre>
      <div className={styles.buttons}><span className={styles.primary}><Check />Allow</span><span className={styles.outline}>Always allow</span><span className={styles.outline}><X />Deny</span></div>
    </div>
  </div>;
}

// The Changes card with a file row's Mention and Revert actions showing.
export const UndoCard = () => <div className={styles.fragment}><ChangesCard hover /></div>;

// `convoy connect` on the reader's machine, trimmed to the lines that say it found the CLIs: apps/cli agent/app/runner.ts.
const connect: Shell = [["convoy connect", [
  "Convoy Agent v0.207.2",
  [["ok", "✓"], " Agent registered"],
  [["dim", "[CLIs]"], " ", ["dim", "claude-code@2.3.4,"], " ", ["dim", "codex@0.166.0"]],
]]];
export const Connect = () => <div className={styles.connect}><Terminal session={connect} /></div>;

// The task's Activity composer with NS-142 attached and the thread's first message typed.
export const AttachAndSend = () => <div className={styles.fragment}><PreviewComposer task={task} worktree model={codex} text={firstMessage} /></div>;

// cli-type-selector.tsx: the runtime list, the selected runtime's submenu with Reasoning and Model, above the composer.
type Runtime = { runtime: PreviewRuntime; name: string; efforts?: string[]; models: (string | [group: string, icon: PreviewRuntime])[]; model: string; effort?: string; mode: string };
const runtimes: Runtime[] = [
  { runtime: "claude-code", name: "Claude Code", efforts: ["Default", "Low", "Medium", "High", "Extra high", "Ultracode"], models: ["Default", "Sonnet 5.5", "Opus 5.5", "Fable 5.2", "Haiku 5.5"], model: "Opus 5.5", effort: "High", mode: "Plan" },
  { runtime: "codex", name: "Codex", efforts: ["Default", "Low", "Medium", "High", "Extra high", "Max", "Ultra"], models: ["Default", "GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6 Luna", "GPT-5.6 Terra"], model: "GPT-6.3 Astra", effort: "Extra high", mode: "Ask to approve" },
  { runtime: "opencode", name: "OpenCode", models: ["Default", ["Anthropic", "claude-code"], ["OpenAI", "codex"]], model: "Default", mode: "Plan" },
  { runtime: "cursor", name: "Cursor", models: ["Default", "Auto", "Composer 2.5", ["Anthropic", "claude-code"], ["OpenAI", "codex"]], model: "Composer 2.5", mode: "Guarded" },
  { runtime: "antigravity", name: "Antigravity", efforts: ["Default", "Low", "High"], models: ["Default", "Gemini 3.8 Flash", "Gemini 3.1 Pro"], model: "Gemini 3.1 Pro", effort: "High", mode: "Ask to approve" },
  { runtime: "github-copilot", name: "Copilot", models: ["Default", "Auto"], model: "Auto", mode: "Ask to approve" },
];
const Item = ({ children, checked = false, sub = false }: { children: ReactNode; checked?: boolean; sub?: boolean }) => <span className={styles.item} data-checked={checked}>{children}{checked && <Check className={styles.check} />}{sub && <ChevronRight className={styles.check} />}</span>;
export function RuntimePicker({ runtime }: { runtime: PreviewRuntime }) {
  const selected = runtimes.find(item => item.runtime === runtime)!;
  return <div className={styles.picker}><div className={styles.pickerWidth}>
    <div className={styles.messages}>
      <User>{firstMessage}</User>
      <Worked time="2m 14s" />
      <p>Failed deliveries now retry timeouts and 5xx responses with exponential backoff, up to five attempts. All 18 delivery tests pass.</p>
      <User>Log each attempt with its delivery ID, so we can trace a retry from start to finish.</User>
      <Worked time="48s" />
      <p>Each attempt now logs the delivery ID, the attempt number and the wait before the next one. A new test checks that the ID stays the same across all five attempts.</p>
    </div>
    <div className={styles.menus}>
      <div className={styles.menu} data-top>{runtimes.map(item => <Item key={item.runtime} checked={item.runtime === runtime}><RuntimeIcon runtime={item.runtime} />{item.name}</Item>)}</div>
      <div className={styles.menu}>
        {selected.efforts && <div data-effort><p>Reasoning</p>{selected.efforts.map(effort => <Item key={effort} checked={effort === (selected.effort ?? "Default")}>{effort}</Item>)}<hr /><p>Model</p></div>}
        {selected.models.map(model => typeof model === "string"
          ? <Item key={model} checked={model === selected.model}>{model}</Item>
          : <Item key={model[0]} sub><RuntimeIcon runtime={model[1]} />{model[0]}</Item>)}
      </div>
    </div>
    <PreviewComposer model={{ runtime, label: selected.model === "Default" ? selected.name : selected.model, effort: selected.effort }} mode={selected.mode} worktree={branch} />
  </div></div>;
}

// The runtime picker with Codex selected over a thread, filling the frame.
export function Runtimes() {
  return <div className={styles.runtimes}>
    <RuntimePicker runtime="codex" />
  </div>;
}

// The queue strip after a run stopped at the plan's usage limit (scheduled-message-row.tsx): Convoy's
// continuation first, then a wake-up the agent scheduled. On a phone the time and label move into the icon's tooltip.
function ScheduledRow({ time, usageLimit = false, children }: { time: string; usageLimit?: boolean; children: string }) {
  return <li>
    {usageLimit ? <><CalendarClock className={styles.wideOnly} /><TimerReset className={styles.phoneOnly} /></> : <CalendarClock />}
    <span className={styles.time}>{time}</span>
    {usageLimit && <span className={styles.sentBy}><TimerReset />Usage limit</span>}
    <span className={styles.queued}>{children}</span>
    <span className={styles.steer}><Send /><span>Send now</span></span><Trash2 className={styles.icon} />
  </li>;
}
export function UsageLimitQueue() {
  return <div className={`${styles.fragment} ${styles.away}`}>
    <div className={styles.messages}>
      <User>Cap the wait between attempts at 10 minutes.</User>
      <p>I&apos;ll add the cap to the backoff schedule in deliver-webhook.ts, then cover it with a test.</p>
    </div>
    <div className={styles.queue}><ul>
      <ScheduledRow time="Today, 06:20 PM" usageLimit>Continue where you stopped.</ScheduledRow>
      <ScheduledRow time="Dec 14, 09:00 AM">Check the retry metrics and close NS-142 if failed deliveries dropped.</ScheduledRow>
    </ul></div>
    <PreviewComposer model={codex} worktree={branch} />
  </div>;
}

// The reply's ⋯ menu (assistant-cli-thread-message.tsx) with Handoff from here open: the new thread is seeded with this
// conversation as a file (cli-thread-handoff.md), and you pick its CLI and model there.
export function HandoffMenu() {
  return <div className={`${styles.fragment} ${styles.branch}`}>
    <p>Here&apos;s the plan: retry timeouts and 5xx responses with exponential backoff, up to five attempts, then mark the delivery failed.</p>
    <div className={styles.replyActions}><Copy /><GitBranch /><MoreHorizontal className={styles.pressed} /></div>
    <div className={styles.menuRow}>
      <div className={styles.menu}>
        <Item><Braces />Raw data</Item>
        <Item><TerminalIcon />Continue locally from here</Item>
        <Item sub><GitBranch />Fork from here</Item>
        <span className={styles.item} data-focused><ArrowRightLeft />Handoff from here<ChevronRight className={styles.check} /></span>
      </div>
      <div className={`${styles.menu} ${styles.submenu}`}>
        <span className={styles.item} data-focused><MessageSquarePlus />In a new thread</span>
        <Item><Plus />In a new tab</Item>
      </div>
    </div>
  </div>;
}

// A fork (cli-thread-fork.md, Thread view): the copied reply, ThreadForkDivider's "Forked from" separator, then the fork's own run.
export function ForkedThread() {
  return <div className={`${styles.fragment} ${styles.messages} ${styles.fork}`}>
    <Worked time="2m 14s" />
    <p>Failed deliveries now retry timeouts and 5xx responses with exponential backoff, up to five attempts. All 18 delivery tests pass.</p>
    <div className={styles.forkDivider}><GitBranch /><span>Forked from <u>Implement retries</u></span></div>
    <User>Retry from the queue instead, and leave the worker as it was.</User>
    <p>I&apos;ll move the backoff into the queue&apos;s redelivery settings and revert deliver-webhook.ts.</p>
  </div>;
}

// base-ref-selector.tsx: the "Start in" menu over the composer bar's pill, as the reader picks New worktree for a first thread.
export function NewWorktree() {
  return <div className={styles.fragment}>
    <div className={`${styles.menu} ${styles.startIn}`}>
      <p>Start in</p>
      <Item><Laptop />Work locally</Item>
      <span className={styles.item} data-focused><Plus />New worktree</span>
    </div>
    <span className={styles.pill}><Laptop />Work locally<ChevronDown /></span>
  </div>;
}

// A teammate's view of the shared thread, streaming: thread-shared-badge.tsx reads "Read-only", and a viewer gets no composer.
export function SharedStage() {
  return <div className={`${styles.stage} ${styles.short}`} data-fit>
    <Header><span className={styles.badge}><Eye />Read-only</span></Header>
    <div className={`${styles.transcript} ${styles.bottom}`}><div className={styles.width}>
      <User>{firstMessage}</User>
      <Worked time="2m 14s" />
      <p>Failed deliveries now retry timeouts and 5xx responses with exponential backoff, up to five attempts. All 18 delivery tests pass.</p>
      <User>Also honor Retry-After on 429 responses.</User>
      <Command command="pnpm test webhooks" running />
      <Working />
    </div></div>
  </div>;
}

// The owner's thread actions menu, open from the header: thread-list-item.tsx.
export function ShareMenu() {
  return <div className={`${styles.fragment} ${styles.shareMenu}`}>
    <Header pressed />
    <div className={styles.menu}>
      <Item><Pencil />Rename</Item>
      <Item><CircleCheck />Mark as done</Item>
      <Item><Pin />Pin</Item>
      <hr />
      <Item><TerminalIcon />Continue locally</Item>
      <Item><Copy />Copy thread ID</Item>
      <span className={styles.item} data-focused><Share2 />Share with project team</span>
      <Item><FileDown />Export to Markdown</Item>
    </div>
  </div>;
}

// A thread group's tab strip in the header: thread-tab-strip.tsx, one line per tab with its task ref, and "New thread in group".
const tabs = ["Plan retry handling", "Implement retries", "Review retry handling"];
export function GroupTabs() {
  return <div className={`${styles.fragment} ${styles.group}`}>
    <div className={styles.tabs}>
      {tabs.map((title, i) => <span key={title} className={styles.tab} data-group-tab data-selected={i === 1}><span className={styles.tabRef}><Bug />{task.id}</span><span className={styles.tabTitle}>{title}</span></span>)}
      <span className={styles.newTab}><Plus /></span>
    </div>
    <div className={styles.messages}><User>{firstMessage}</User><Working /></div>
  </div>;
}

// DoneThreadMenu in thread-tab-strip.tsx, after the reader went back to Implement retries and marked the fork done: the
// fork's tab left the strip, and the menu under the Done button (after ⋯) lists it struck through, its task ref kept.
export function DoneMenu() {
  return <div className={`${styles.fragment} ${styles.group} ${styles.doneFrame}`}>
    <div className={styles.tabs}>
      <span className={styles.tab} data-group-tab data-selected><span className={styles.tabRef}><Bug />{task.id}</span><span className={styles.tabTitle}>Implement retries</span></span>
      <span className={styles.newTab}><Plus /></span>
      <span className={styles.tabActions}><MoreHorizontal /><span className={styles.doneButton} aria-label="Done threads"><CircleCheckBig /></span></span>
    </div>
    <div className={`${styles.menu} ${styles.doneMenu}`} data-done-menu><span className={styles.item}><span className={styles.tabRef}><Bug />{task.id}</span><span className={styles.struck}>Forked from: Implement retries</span></span></div>
    <div className={styles.messages}><p>Failed deliveries now retry timeouts and 5xx responses with exponential backoff, up to five attempts. All 18 delivery tests pass.</p></div>
  </div>;
}

// `convoy threads --help`, trimmed to its commands: apps/cli src/commands/threads. On a phone only the names show.
const commands: [string, string][] = [
  ["list", "List CLI threads in a project, or one thread group's members"],
  ["get", "Get a CLI thread, or a thread group's metadata"],
  ["messages", "Read a CLI thread's most recent messages, oldest first"],
  ["create", "Create a CLI thread and queue its first message"],
  ["send", "Queue a message in a CLI thread for its next run"],
  ["scheduled", "List a thread's scheduled messages that have not been sent yet"],
  ["unschedule", "Delete a scheduled message before it is sent"],
  ["done", "Mark a settled thread as done and read; rejects running group members"],
  ["attach-task", "Attach a task to a thread started without one"],
  ["attach-pr", "Attach a GitHub pull request to a thread that has none, and print its Convoy link for messages"],
  ["watch-pr", "Watch the thread's pull request: Convoy messages the thread when its checks, conflicts, or comments change"],
  ["unwatch-pr", "Stop watching the thread's pull request; it stays attached"],
  ["attach", "Attach files to the agent's current reply in a CLI thread, optionally reporting a check"],
  ["checks", "List the checks that apply to a thread (its task's, or its own without one), with their current status"],
  ["move-worktree", "Start the thread's next run in a worktree of its repository on this machine"],
];
export const CliCommands = () => <div className={styles.help}>
  <code><span>$</span> convoy threads --help</code>
  <code>Commands:</code>
  <dl>{commands.map(([name, description]) => <div key={name}><dt>{name}</dt><dd>{description}</dd></div>)}</dl>
</div>;

// Image annotations (cli-thread-image-annotations.md): the agent's screenshot of the deliveries page, drawn as an SVG.
const INK = "#e11d48";
const deliveries = [["dlv_8f2a", "Delivered", "1"], ["dlv_31c9", "Retrying", "3"], ["dlv_77de", "Failed", "5"], ["dlv_0b4e", "Delivered", "2"]] as const;
// `head` names the arrowhead marker; ids must differ between shots on one page.
function DeliveriesShot({ head }: { head: string }) {
  return <svg viewBox="0 0 600 340" className={styles.shot} role="img" aria-label="Webhook deliveries page with two numbered notes and an arrow">
    <defs><marker id={head} viewBox="0 0 10 10" refX="0" refY="5" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill={INK} /></marker></defs>
    <rect width="600" height="340" fill="#fafafa" />
    <rect width="132" height="340" fill="#f4f4f5" />
    <rect x="16" y="18" width="20" height="20" rx="5" fill="#18181b" /><text x="44" y="33" fontSize="12" fontWeight="600" fill="#18181b">Northstar</text>
    {["Inbox", "Webhooks", "Settings"].map((label, i) => <g key={label}><rect x="12" y={60 + i * 28} width="108" height="22" rx="4" fill={i === 1 ? "#e4e4e7" : "none"} /><text x="22" y={75 + i * 28} fontSize="11" fill="#3f3f46">{label}</text></g>)}
    <text x="156" y="44" fontSize="18" fontWeight="600" fill="#18181b">Deliveries</text>
    <rect x="504" y="26" width="72" height="26" rx="6" fill="#18181b" /><text x="540" y="43" fontSize="11" fill="#fff" textAnchor="middle">Retry all</text>
    {deliveries.map(([id, status, attempts], i) => {
      const y = 72 + i * 58;
      const tone = status === "Delivered" ? ["#dcfce7", "#15803d"] : status === "Retrying" ? ["#fef9c3", "#a16207"] : ["#fee2e2", "#b91c1c"];
      return <g key={id}>
        <rect x="156" y={y} width="420" height="46" rx="6" fill="#fff" stroke="#e4e4e7" />
        <text x="172" y={y + 27} fontSize="12" fill="#18181b" fontFamily="ui-monospace, monospace">{id}</text>
        <text x="300" y={y + 27} fontSize="11" fill="#71717a">{attempts} {attempts === "1" ? "attempt" : "attempts"}</text>
        <rect x="490" y={y + 13} width="70" height="20" rx="10" fill={tone[0]} /><text x="525" y={y + 27} fontSize="10" fill={tone[1]} textAnchor="middle">{status}</text>
      </g>;
    })}
    <>
      <line x1="372" y1="214" x2="336" y2="198" stroke={INK} strokeWidth="4" strokeLinecap="round" markerEnd={`url(#${head})`} />
      <g><circle cx="388" cy="222" r="10" fill={INK} stroke="#fff" strokeWidth="2" /><text x="388" y="226" fontSize="11" fontWeight="700" fill="#fff" textAnchor="middle">1</text></g>
      <g><circle cx="540" cy="22" r="10" fill={INK} stroke="#fff" strokeWidth="2" /><text x="540" y="26" fontSize="11" fontWeight="700" fill="#fff" textAnchor="middle">2</text></g>
    </>
  </svg>;
}

// The annotator in edit mode (image-annotations/image-annotator.tsx): note 1's comment box open, the toolbar below.
export function AnnotateStage() {
  return <div className={`${styles.stage} ${styles.annotator}`} data-fit>
    <div className={styles.annotatorTitle}>deliveries-annotated.png</div>
    <div className={styles.annotatorImage}>
      <DeliveriesShot head="annotate-stage-head" />
      <form className={styles.note} style={{ left: `${(388 / 600) * 100}%`, top: `${(222 / 340) * 100}%` }}>
        <span>Show when the next attempt runs</span><span className={styles.noteSend}><ArrowUp /></span>
      </form>
    </div>
    <div className={styles.toolbar}>
      <span><MousePointer2 />Select</span><span data-selected><MapPin />Note</span><span><ArrowUpRight />Arrow</span><span><PenLine />Draw</span>
      <i /><Undo2 /><Trash2 /><i />
      <span>Cancel</span><b>Add to message</b>
    </div>
  </div>;
}

// The text block before the image that Claude Code reads (apps/cli runtimes/message-format.ts).
export const AnnotationLabel = () => <div className={`${styles.help} ${styles.label}`}>
  <code>attachment: &quot;deliveries-annotated.png&quot; (image/png)</code>
  <code>annotated copy of &quot;deliveries.png&quot;</code>
  <code>notes, numbered as on the image:</code>
  <code>1. Show when the next attempt runs</code>
  <code>2. Rename to Retry failed</code>
</div>;

// The sent message: the marked-up image and its numbered notes under it (annotation-notes.tsx).
export function AnnotatedMessage() {
  return <div className={`${styles.fragment} ${styles.sentAnnotation}`}>
    <DeliveriesShot head="annotated-message-head" />
    <ol><li><b>1</b>Show when the next attempt runs</li><li><b>2</b>Rename to Retry failed</li></ol>
    <User>Fix these two.</User>
  </div>;
}
