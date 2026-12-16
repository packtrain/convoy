"use client";

import { useEffect, useRef, useState } from "react";
import { Bug, Layers3, Sparkles, SquareCheckBig, Circle, CircleCheck, Loader, Eye, ChevronRight, Check, Plus, List, LayoutGrid, ListFilter, Search, ChevronsUp, ChevronUp, ChevronDown, Flame, Minus, Signal, User, UserRound, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { TaskSidebar } from "../task-sidebar";
import { RuntimeIcon } from "../runtime-icons";
import { ListPicker } from "../list-picker";
import { projectAgents, projectLists, projectPeople, type ProjectTask, type RunState } from "./fixtures";
import styles from "./project-organization-preview.module.css";

const types = { bug: { Icon: Bug, color: "#ef4444" }, epic: { Icon: Layers3, color: "#8b5cf6" }, feature: { Icon: Sparkles, color: "#22c55e" }, task: { Icon: SquareCheckBig, color: "#64748b" } };
const statuses = { "To Do": { Icon: Circle, color: "#898989" }, "In Progress": { Icon: Loader, color: "#f59e0b" }, "In Review": { Icon: Eye, color: "#3b82f6" }, Done: { Icon: CircleCheck, color: "#10b981" } };
export function TaskRef({ task }: { task: ProjectTask }) {
  const { Icon, color } = types[task.type];
  return <span className={styles.reference}><Icon style={{ color }} aria-label={task.type} />{task.id}</span>;
}
export function StatusIcon({ status }: { status: ProjectTask["status"] }) {
  const { Icon, color } = statuses[status];
  return <Icon style={{ color }} />;
}
export function Status({ task }: { task: ProjectTask }) {
  return <span className={styles.status}><StatusIcon status={task.status} /><span>{task.status}</span></span>;
}
// Product PRIORITY_CONFIG, in Board column order.
const priorities: Record<string, { Icon: LucideIcon; color: string }> = { Critical: { Icon: Flame, color: "#e11d48" }, High: { Icon: ChevronsUp, color: "#dc2626" }, Medium: { Icon: ChevronUp, color: "#d97706" }, Low: { Icon: ChevronDown, color: "#3b82f6" }, None: { Icon: Minus, color: "var(--muted)" } };
export function PriorityIcon({ priority }: { priority: string }) {
  const { Icon, color } = priorities[priority];
  return <Icon style={{ color }} />;
}
export function Priority({ task, compact = false }: { task: ProjectTask; compact?: boolean }) {
  return <span className={styles.priority} title={`${task.priority} priority`}><PriorityIcon priority={task.priority} />{!compact && task.priority}</span>;
}
export function Avatar({ name, color }: { name: string; color?: string }) {
  return <span className={styles.avatar} style={color ? { background: color, color: "#fff" } : undefined} title={name} aria-label={name}>{name.trim().slice(0, 1).toUpperCase()}</span>;
}
// Product TaskAssigneeSplitAvatar: the delegated agent in front, its owner behind.
export function Assignee({ task }: { task: ProjectTask }) {
  const agent = projectAgents.find(item => item.name === task.agent);
  return <span className={styles.assignee}><Avatar name={task.owner} />{agent && <Avatar {...agent} />}</span>;
}
function Progress({ subtasks }: { subtasks: ProjectTask[] }) {
  const done = subtasks.filter(task => task.status === "Done").length, total = subtasks.length;
  return <span className={styles.progress}><svg viewBox="0 0 14 14" aria-label={`${done} of ${total} subtasks complete`} style={{ transform: "rotate(-90deg)" }}><circle cx="7" cy="7" r="5" fill="none" stroke="#9292924d" strokeWidth="2" /><circle cx="7" cy="7" r="5" fill="none" stroke="#10b981" strokeWidth="2" strokeLinecap="round" strokeDasharray={10 * Math.PI} strokeDashoffset={10 * Math.PI * (1 - done / total)} /></svg>{done}/{total}</span>;
}
const runLabels: Record<RunState, string> = { queued: "Queued", working: "Working", waiting: "Waiting", done: "Done", failed: "Failed" };
// Product 3×4 SnakeLoader, the Working mark.
export function Snake() {
  return <span className={styles.snake}>{[[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [2, 3], [1, 3], [0, 3], [0, 2], [0, 1]].map(([x, y], i) => <i key={i} style={{ left: x * 2, top: y * 2, animationDelay: `${i * .08}s` }} />)}</span>;
}
// Product AgentThreadWorkBadge: runtime icon with the run's state at its corner.
function RunBadge({ runtime, state }: { runtime: NonNullable<ProjectTask["runtime"]>; state: RunState }) {
  return <span className={styles.run} role="img" aria-label={`${runLabels[state]} run`}><RuntimeIcon runtime={runtime} /><span className={styles.runState} data-run={state}>{state === "working" && <Snake />}</span></span>;
}
// Product AgentThreadWorkCell: the latest thread in front, one earlier thread stacked behind it.
export function Run({ task, onOpen }: { task: ProjectTask; onOpen?: (id: string) => void }) {
  if (!task.runtime) return <span className={styles.muted}>—</span>;
  const badges = <><RunBadge runtime={task.runtime} state={task.run ?? (task.status === "In Progress" ? "working" : "done")} />{task.earlierRun && <RunBadge runtime={task.earlierRun.runtime} state={task.earlierRun.run} />}</>;
  return onOpen ? <button type="button" className={`${styles.runs} ${styles.runButton}`} aria-label={`Open ${task.id} thread`} onClick={() => onOpen(task.id)}>{badges}</button> : <span className={styles.runs}>{badges}</span>;
}

export type BoardGroup = "status" | "assignee" | "owner" | "priority";
export type TableSection = { name: string; color: string; ids: string[] };
type Column = { key: string; title: string; mark: ReactNode; has: (task: ProjectTask) => boolean };
// Board columns per product groups.tsx. Assignee: No assignee, project agents, then people; a delegated task sits under its agent.
// Owner: No owner, then people; a delegated task stays under its owner. Every member has a column.
const boardColumns = (group: BoardGroup): Column[] => group === "priority"
  ? Object.keys(priorities).map(priority => ({ key: priority, title: priority, mark: <PriorityIcon priority={priority} />, has: task => task.priority === priority }))
  : group === "status"
  ? (Object.keys(statuses) as ProjectTask["status"][]).map(status => ({ key: status, title: status, mark: <StatusIcon status={status} />, has: task => task.status === status }))
  : [
    { key: "none", title: group === "owner" ? "No owner" : "No assignee", mark: <User className={styles.muted} />, has: () => false },
    ...(group === "owner" ? [] : projectAgents.map(agent => ({ key: agent.name, title: agent.name, mark: <Avatar {...agent} />, has: (task: ProjectTask) => task.agent === agent.name }))),
    ...projectPeople.map(owner => ({ key: owner, title: owner, mark: <Avatar name={owner} />, has: (task: ProjectTask) => (group === "owner" || !task.agent) && task.owner === owner })),
  ];
// Section tints follow product sectionStyle (Tint): 8% on the header, 4% on its rows.
const tint = (color: string | undefined, percent: number) => color ? { background: `color-mix(in srgb, ${color} ${percent}%, transparent)` } : undefined;

// Product table, KanbanCard and task-detail-sidebar references: landing-hero.md.
export function ProjectOrganizationPreview({ listName = "Milestone 1", initialMode = "table", initialTaskId, onModeChange, groupBy = "status", sections, startAt, compact = false, phoneCrop = false, onOpenRun }: { phoneCrop?: boolean; onOpenRun?: (id: string) => void; listName?: string; initialMode?: "table" | "board"; initialTaskId?: string; onModeChange?: (mode: "table" | "board") => void; groupBy?: BoardGroup; sections?: TableSection[]; startAt?: string; compact?: boolean }) {
  const list = projectLists.find(item => item.name === listName) ?? projectLists[2];
  const [tasks, setTasks] = useState(list.tasks);
  const toggleDone = (id: string) => setTasks(items => items.map(task => task.id === id ? { ...task, status: task.status === "Done" ? "To Do" : "Done" } : task));
  const [mode, setMode] = useState<"table" | "board">(initialMode);
  const changeMode = (next: "table" | "board") => { setMode(next); onModeChange?.(next); };
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ProjectTask | null>(() => tasks.find(task => task.id === initialTaskId) ?? null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // A Board crop may open scrolled to a column, with the column before it peeking in so the scroll shows.
  const viewport = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const view = viewport.current, column = startAt ? view?.querySelector<HTMLElement>(`[data-column="${startAt}"]`) : null;
    if (!view || !column) return;
    // Observed, so a crop in a hidden tab panel scrolls once it is shown and has a width.
    // Wide: 48px of the previous column. Narrow: one column, centred as scroll snap would leave it.
    const observer = new ResizeObserver(() => { view.scrollLeft = column.offsetLeft - (view.clientWidth > 650 ? 48 : (view.clientWidth - column.offsetWidth) / 2); });
    observer.observe(view);
    return () => observer.disconnect();
  }, [startAt]);
  // Only user actions move focus; an initially open task must not scroll the page to itself.
  const userChanged = useRef(false);
  useEffect(() => {
    if (!userChanged.current) return;
    if (selected) closeRef.current?.focus();
    else trigger.current?.focus();
  }, [selected]);
  const visible = tasks.filter(task => (mode === "board" ? !task.parent : !task.parent || expanded) && `${task.title} ${task.id}`.toLowerCase().includes(query.toLowerCase()));
  const tableTasks = visible.toSorted((a, b) => {
    const order = (task: ProjectTask) => tasks.findIndex(item => item.id === (task.parent ?? task.id)) + (task.parent ? .1 + tasks.indexOf(task) / 100 : 0);
    return order(a) - order(b);
  });
  const open = (task: ProjectTask, button: HTMLButtonElement) => { userChanged.current = true; trigger.current = button; setSelected(task); };
  const close = () => { userChanged.current = true; setSelected(null); };
  const children = selected ? tasks.filter(task => task.parent === selected.id) : [];
  const rootOf = (task: ProjectTask) => task.parent ?? task.id;
  // "No section" always leads, as in the product (task-sections.md).
  const groups = sections && [{ name: "No section", color: undefined, ids: tableTasks.map(rootOf).filter(id => !sections.some(section => section.ids.includes(id))) }, ...sections];
  const row = (task: ProjectTask, style?: { background: string }, group?: string) => <tr key={task.id} data-done={task.status === "Done"} data-group={group} style={style}>
    <td><div className={styles.nameCell} style={task.parent ? { paddingLeft: 24 } : undefined}>
      {task.id === "NS-139" ? <button type="button" className={styles.expand} aria-label="Toggle delivery plan subtasks" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}><ChevronRight style={{ transform: expanded ? "rotate(90deg)" : undefined }} /></button> : <span className={styles.expandSpace} />}
      <label className={styles.completion}><input type="checkbox" aria-label="Complete task" checked={task.status === "Done"} onChange={() => toggleDone(task.id)} /><Check aria-hidden /></label>
      <button type="button" className={styles.taskTitle} onClick={event => open(task, event.currentTarget)}>{task.title}</button>
      {task.id === "NS-139" && <Progress subtasks={tasks.filter(item => item.parent === task.id)} />}
      <TaskRef task={task} />
    </div></td>
    <td><Status task={task} /></td><td><Run task={task} onOpen={onOpenRun} /></td><td><Priority task={task} compact /></td><td><Assignee task={task} /></td>
  </tr>;

  return <section className={`${styles.preview} ${compact ? styles.compact : ""} ${phoneCrop ? styles.phoneCrop : ""}`} aria-label="Project organization preview" data-project-view={mode}>
    <div className={styles.surface} inert={selected ? true : undefined}>
      <header className={styles.toolbar}>
        <h2>Northstar</h2>
        <div className={styles.viewToggle} aria-label="Project view">
          <button type="button" aria-label="Table view" aria-pressed={mode === "table"} onClick={() => changeMode("table")}><List /></button>
          <button type="button" aria-label="Kanban view" aria-pressed={mode === "board"} onClick={() => changeMode("board")}><LayoutGrid /></button>
        </div>
        <ListPicker name={list.name} color={list.color} className={styles.listPill} />
        <span className={styles.filter}><ListFilter />All</span>
        <label className={styles.search}><Search /><input aria-label="Search project tasks" placeholder="Search" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <Avatar name="Alex Morgan" />
      </header>
      <div className={styles.viewport} ref={viewport} tabIndex={0} aria-label={mode === "table" ? "Project task table" : "Project kanban board"}>
        {mode === "table" ? <table className={styles.table}>
          <thead><tr>{["Task", "Status", "Runs"].map(name => <th key={name}><span>{name}</span></th>)}<th aria-label="Priority"><Signal /></th><th aria-label="Assignee"><UserRound /></th></tr></thead>
          <tbody>{groups ? groups.map(group => [
            <tr key={group.name} className={styles.sectionRow} data-group={group.name} style={tint(group.color, 8)}><td colSpan={5}><div className={styles.sectionName}><ChevronRight /><span data-muted={!group.color}>{group.name}</span></div></td></tr>,
            ...tableTasks.filter(task => group.ids.includes(rootOf(task))).map(task => row(task, tint(group.color, 4), group.name)),
          ]) : tableTasks.map(task => row(task))}</tbody>
        </table> : <div className={styles.board}>{boardColumns(groupBy).map(column => <section className={styles.column} key={column.key} data-column={column.title}>
          <header>{column.mark}<h3>{column.title}</h3><span>{visible.filter(column.has).length}</span><Plus /></header>
          {visible.filter(column.has).map(task => <button type="button" className={styles.card} data-done={task.status === "Done"} key={task.id} onClick={event => open(task, event.currentTarget)} aria-label={`Open ${task.id}: ${task.title}`}>
            <h4>{task.title}</h4><p>{task.description}</p>
            <div className={styles.cardFooter}><TaskRef task={task} /><span className={styles.cardMeta}>{task.runtime && <Run task={task} />}{task.id === "NS-139" && <Progress subtasks={tasks.filter(item => item.parent === task.id)} />}<Priority task={task} compact /><Assignee task={task} /></span></div>
          </button>)}
        </section>)}</div>}
        {visible.length === 0 && <p className={styles.empty}>No tasks found</p>}
      </div>
    </div>
    {selected && <section role="dialog" aria-modal="true" aria-label={`Task details: ${selected.id}`} className={styles.details} onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); close(); }
      if (event.key === "Tab") {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),textarea:not([disabled]),[tabindex="0"]'));
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <TaskSidebar thread={selected} variant="project" onClose={close} closeRef={closeRef} details={{
        list: list.name, listColor: list.color, status: selected.status, priority: selected.priority, owner: selected.owner,
        description: selected.description, subtasks: children, parent: tasks.find(task => task.id === selected.parent),
      }} />
    </section>}
  </section>;
}
