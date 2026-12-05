import type { CSSProperties, ReactNode } from "react";
import { ArrowUpRight, Bug, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleDashed, Copy, GitPullRequest, ListTree, Plus, Search, Signal, SquareTerminal, Tag, UserRound, Wrench, X, Zap } from "lucide-react";
import { threads } from "../fixtures";
import { PreviewComposer } from "../preview-composer";
import { WorkspaceNavigation } from "../preview-navigation";
import { Assignee, Avatar, PriorityIcon, ProjectOrganizationPreview, Run, StatusIcon, TaskRef } from "./project-organization-preview";
import { projectAgents, projectLists, type ProjectTask } from "./fixtures";
import table from "./project-organization-preview.module.css";
import styles from "./fragments.module.css";

// Small crops of the project screen for feature pages. Sources are named per fragment.
// A crop narrower than 400px draws the Table's compact layout: the status as its icon alone.
const task = (id: string) => projectLists.flatMap(list => list.tasks).find(item => item.id === id)!;
const tint = (color: string, percent: number) => ({ background: `color-mix(in srgb, ${color} ${percent}%, transparent)` });
// The first message of the Implementer agent's Automation, and so of the thread it starts.
const firstMessage = "Implement this task. Read its description and plan first, then open a pull request and move the task to In Review.";

const status = (item: ProjectTask) => <span className={styles.status}><StatusIcon status={item.status} /><span>{item.status}</span></span>;

// Only a crop that shows nesting (`tree`) keeps the Table's chevron column.
function Row({ task, state, style, tree = false, children = status(task) }: { task: ProjectTask; state?: "selected" | "editing"; style?: CSSProperties; tree?: boolean; children?: ReactNode }) {
  return <div className={styles.row} data-state={state} data-done={task.status === "Done"} style={style}>
    <span className={table.nameCell} style={task.parent ? { paddingLeft: 24 } : undefined}>
      {!tree ? null : task.id === "NS-139" ? <ChevronRight className={styles.open} /> : <span className={table.expandSpace} />}
      <span className={table.completion}><input type="checkbox" tabIndex={-1} aria-hidden readOnly checked={task.status === "Done"} /><Check aria-hidden /></span>
      <span className={table.taskTitle}>{task.title}{state === "editing" && <i className={styles.caret} />}</span>
      <span className={styles.ref}><TaskRef task={task} /></span>
    </span>
    {children}
  </div>;
}
// Status, Runs and Assignee cells, as in the Table.
const agentCells = (item: ProjectTask) => <>{status(item)}<span className={styles.center}><Run task={item} /></span><span className={styles.center}><Assignee task={item} /></span></>;

// Three Table rows with delegated tasks and their runs: task-table columns.tsx.
export function DelegatedRows() {
  return <div className={styles.fragment} style={{ width: 600 }}>
    <div className={`${styles.rows} ${styles.agentRows}`}>
      {["NS-142", "NS-136", "NS-139"].map(id => <Row key={id} task={task(id)}>{agentCells(task(id))}</Row>)}
    </div>
  </div>;
}

// "Start agent thread" over the project Table: agent-automation-composer-dialog.tsx.
export function DelegationComposer() {
  const item = task("NS-142");
  return <div className={styles.scene}>
    <ProjectOrganizationPreview compact />
    <div className={styles.overlay} />
    <div className={`${styles.dialog} ${styles.composerDialog}`} role="dialog" aria-label="Start agent thread">
      <div className={styles.dialogTitle}>Start agent thread<X /></div>
      <PreviewComposer task={{ id: item.id, title: item.title, icon: Bug, color: "#ef4444" }} agent={item.agent} text={firstMessage} tools={<span className={styles.autoStart}><Zap /><span>Ask each time</span><ChevronDown /></span>} />
    </div>
  </div>;
}

// Runs popover with the viewer's latest thread: agent-thread-work-cell.tsx and thread-mini-preview.tsx.
export function RunsPopover() {
  const item = task("NS-142"), thread = threads[0];
  return <div className={styles.fragment}>
    <div className={`${styles.rows} ${styles.agentRows}`}><Row task={item} state="selected">{agentCells(item)}</Row></div>
    <div className={styles.popover}>
      <div className={styles.popoverHead}><ChevronLeft /><b>Implement retries</b><span><Plus />Start new</span><ArrowUpRight /></div>
      <div className={styles.transcript}>
        <p className={styles.bubble}>{firstMessage}</p>
        <p>{thread.intro}</p>
        <p className={styles.tools}><Wrench />{thread.tools.length} tool calls</p>
      </div>
    </div>
  </div>;
}

// A command an agent ran in its thread and the comment it left, then the task's Links row, set apart:
// terminal-tool-part.tsx, task-detail-links.tsx, comment-item.tsx and attribution/author.tsx.
export function AgentUpdate() {
  const agent = projectAgents.find(item => item.name === "Implementer")!;
  const command = 'convoy tasks comments add NS-142 --message "Retries pass their tests. Ready for review."';
  return <div className={styles.fragment}>
    {/* Each word is its own box, so a narrow crop never breaks a flag or a ref in two. */}
    <div className={styles.command}><SquareTerminal /><code>{command.split(" ").flatMap((word, i) => [<span key={i}>{word}</span>, " "])}</code></div>
    <div className={styles.comment}>
      <Avatar {...agent} />
      <div><p><b>Implementer for Alex Morgan</b><small>now</small></p><p>Retries pass their tests. Ready for review.</p></div>
    </div>
    <div className={styles.links}><span>Links</span><span><GitPullRequest /><span>PR: {task("NS-142").title}</span></span></div>
  </div>;
}

const kbd = (key: string) => <kbd className={styles.kbd}>{key}</kbd>;

// Row context menu: task-context-menu.tsx and task-action-menu-items.tsx, focused on "Move to backlog".
export function MoveToBacklogMenu() {
  const item = (icon: ReactNode, label: string, end?: ReactNode, focused = false) => <span className={styles.item} data-focused={focused}>{icon}{label}{end && <span className={styles.end}>{end}</span>}</span>;
  const target = task("NS-136");
  return <div className={styles.fragment}>
    <div className={styles.rows}><Row task={target} state="selected" /></div>
    <div className={styles.menu}>
      {item(<StatusIcon status={target.status} />, "Status", <>{kbd("S")}<ChevronRight /></>)}
      {item(<Signal />, "Priority", <>{kbd("P")}<ChevronRight /></>)}
      {item(<UserRound />, "Assignee", <>{kbd("A")}<ChevronRight /></>)}
      {item(<Tag />, "Label", <>{kbd("L")}<ChevronRight /></>)}
      <hr />
      {item(<CheckCircle2 />, "Mark complete", kbd("Space"))}
      {item(<CircleDashed />, "Move to backlog", undefined, true)}
      {item(<ListTree />, "Move to", <>{kbd("M")}<ChevronRight /></>)}
      <hr />
      {item(<Copy />, "Duplicate task", <>{kbd("⌘")}{kbd("D")}</>)}
    </div>
  </div>;
}

// "Add section..." under the last section's own "Add task..." row: section-header.tsx AddSectionInput, add-task-row.tsx.
export function AddSection() {
  const color = "#3b82f6";
  return <div className={styles.fragment}>
    <div className={styles.rows}>
      <div className={styles.sectionHead} style={tint(color, 8)}><ChevronRight /><span>Dashboard</span></div>
      {["NS-136", "NS-135"].map(id => <Row key={id} task={task(id)} style={tint(color, 4)} />)}
      <div className={`${styles.row} ${styles.addRow} ${styles.addTask}`} style={tint(color, 4)}><Plus /><span>Add task...</span></div>
      <div className={`${styles.row} ${styles.addRow}`} data-state="editing"><Plus /><span>Docs<i className={styles.caret} /></span></div>
    </div>
  </div>;
}

// A subtask title in edit mode under its expanded parent: task-row.tsx focus ring and name-cell.tsx.
export function EditingSubtask() {
  return <div className={styles.fragment}>
    <div className={styles.rows}>
      <Row task={task("NS-139")} tree />
      <Row task={task("NS-151")} tree />
      <Row task={task("NS-152")} state="editing" tree />
      <Row task={task("NS-142")} tree />
    </div>
  </div>;
}

// Find task with a ref typed: global-task-quick-open.tsx and task-selector-option-content.tsx.
export function FindTask() {
  const item = task("NS-142");
  const list = projectLists.find(entry => entry.tasks.includes(item))!;
  return <div className={styles.fragment}>
    <div className={`${styles.dialog} ${styles.inline}`} role="dialog" aria-label="Find task">
      <label className={styles.input}><Search /><span>NS-142<i className={styles.caret} /></span><X className={styles.end} /></label>
      <div className={styles.tabs}><span data-active>Active</span><span>Archived</span></div>
      <div className={styles.results}>
        <div className={styles.result} data-selected>
          <span className={styles.resultName}><TaskRef task={item} /><span>{item.title}</span></span>
          <span className={styles.badge}><Circle style={{ color: list.color }} />{list.name}</span>
          <StatusIcon status={item.status} />
          <PriorityIcon priority={item.priority} />
        </div>
      </div>
    </div>
  </div>;
}

// A shell session in the `convoy` CLI, with the output each command prints: apps/cli src/commands/{lists,tasks}.
// An output line is plain text or segments, where a tuple colors its text.
export type Shell = [command: string, output: (string | (string | [tone: "ok" | "dim", text: string])[])[]][];
const listsSession: Shell = [
  ['convoy lists create --name "Milestone 3" --ref M3', [[["ok", "✓"], " List created"], "  Milestone 3", [["dim", "  ID: ns72q8vd4c3kz0m6y1t9wbhe5r8kgj4x"]]]],
  ['convoy tasks create --name "Replay a delivery" --list M3', [[["ok", "✓"], " Task created"], "  NS-181 Replay a delivery", [["dim", "  ID: k17b3w9dx2rf6n0q8c5ym4ta1e8kgj7v"]]]],
  ["convoy tasks move-to-list NS-157 NS-159 --list M3", [[["ok", "✓"], " Moved 2 task(s) to Milestone 3 (M3)"]]],
  ["convoy tasks artifacts create NS-181 --name Plan --content-file plan.md", [[["ok", "✓"], " Artifact created"], "  Plan", [["dim", "  ID: n9748fh2ckq6v1mz3w0bx5rd7s8kgj2p"]]]],
];

export function Terminal({ session = listsSession }: { session?: Shell }) {
  return <div className={`${styles.fragment} ${styles.terminal}`}>
    {session.map(([command, lines]) => <div key={command} className={styles.entry}>
      {/* Each word is its own box, so a narrow crop never breaks a flag in two. */}
      <code><span className={styles.prompt}>$</span> {command.split(" ").flatMap((word, j) => [<span key={j}>{word}</span>, " "])}</code>
      {lines.map((line, j) => <code key={j}>{typeof line === "string" ? line : line.map((part, k) => typeof part === "string" ? part : <span key={k} className={styles[part[0]]}>{part[1]}</span>)}</code>)}
    </div>)}
  </div>;
}

// The project sidebar with its Lists beside the open List's Table: app-sidebar.tsx and the project Table.
const sidebarLists = [["Backlog", "#898989"], ["Inbox", "#898989"], ["Milestone 1", "#93c5fd"], ["Milestone 2", "#3b82f6"], ["Milestone 3", "#1d4ed8"], ["Ideas", "#eab308"]];
export function ListsSidebar() {
  return <div className={styles.listsScene}>
    <WorkspaceNavigation destination="project" selectedList="Milestone 2" lists={sidebarLists} />
    <ProjectOrganizationPreview listName="Milestone 2" compact />
  </div>;
}
