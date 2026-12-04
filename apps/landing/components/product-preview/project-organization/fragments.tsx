import type { ReactNode } from "react";
import { Archive, Calendar, Check, CheckCircle2, ChevronDown, ChevronRight, Circle, CircleDashed, Copy, Flag, ListTree, Search, Signal, Tag, Trash2, User, UserRound, X } from "lucide-react";
import { Priority, PriorityIcon, ProjectOrganizationPreview, Status, StatusIcon, TaskRef } from "./project-organization-preview";
import { projectLists, type ProjectTask } from "./fixtures";
import table from "./project-organization-preview.module.css";
import styles from "./fragments.module.css";

// Small crops of the project screen for feature-page caption cells. Sources are named per fragment.
const task = (id: string) => projectLists.flatMap(list => list.tasks).find(item => item.id === id)!;

function Row({ task, state, children }: { task: ProjectTask; state?: "selected" | "editing"; children?: ReactNode }) {
  return <div className={styles.row} data-state={state} data-done={task.status === "Done"}>
    <span className={table.nameCell} style={task.parent ? { paddingLeft: 24 } : undefined}>
      {task.id === "NS-139" ? <ChevronRight className={styles.open} /> : <span className={table.expandSpace} />}
      <span className={table.completion}><input type="checkbox" tabIndex={-1} aria-hidden readOnly checked={task.status === "Done"} /><Check aria-hidden /></span>
      <span className={table.taskTitle}>{task.title}{state === "editing" && <i className={styles.caret} />}</span>
      <TaskRef task={task} />
    </span>
    {children}
  </div>;
}

// Row context menu: task-context-menu.tsx and task-action-menu-items.tsx, focused on "Move to backlog".
export function MoveToBacklogMenu() {
  const item = (icon: ReactNode, label: string, end?: ReactNode, focused = false) => <span className={styles.item} data-focused={focused}>{icon}{label}{end && <span className={styles.end}>{end}</span>}</span>;
  const kbd = (key: string) => <kbd className={styles.kbd}>{key}</kbd>;
  return <div className={styles.fragment}>
    <div className={styles.rows}><Row task={task("NS-131")} state="selected"><Status task={task("NS-131")} /></Row></div>
    <div className={styles.menu} style={{ marginLeft: 120 }}>
      {item(<StatusIcon status="To Do" />, "Status", <ChevronRight />)}
      {item(<Signal />, "Priority", <ChevronRight />)}
      {item(<UserRound />, "Assignee", <ChevronRight />)}
      {item(<Tag />, "Label", <ChevronRight />)}
      <hr />
      {item(<CheckCircle2 />, "Mark complete", kbd("Space"))}
      {item(<CircleDashed />, "Move to backlog", undefined, true)}
      {item(<ListTree />, "Move to", <>{kbd("M")}<ChevronRight /></>)}
      <hr />
      {item(<Copy />, "Duplicate task", <>{kbd("⌘")}{kbd("D")}</>)}
    </div>
  </div>;
}

// Task cell with type and ref, then the Priority and Label columns: task-table columns.tsx, label-cell.tsx.
export function TaskFieldsRows() {
  const labels: Record<string, [string, string]> = { "NS-142": ["Retries", "#f59e0b"], "NS-135": ["Dashboard", "#8b5cf6"], "NS-130": ["Docs", "#14b8a6"] };
  return <div className={styles.fragment}>
    <div className={`${styles.rows} ${styles.fields}`}>
      <div className={styles.head}><span>Task</span><span>Priority</span><span>Label</span></div>
      {Object.entries(labels).map(([id, [name, color]]) => <Row key={id} task={task(id)}>
        <span className={styles.center}><Priority task={task(id)} compact /></span>
        <span><span className={styles.chip}><i style={{ background: color }} />{name}</span></span>
      </Row>)}
    </div>
  </div>;
}

// Two selected rows and the bulk toolbar: multi-select-toolbar.tsx.
export function BulkSelection() {
  const button = (icon: ReactNode, label: string, chevron = true) => <span className={styles.toolButton} aria-label={label}>{icon}{chevron && <ChevronDown className={styles.chevron} />}</span>;
  return <div className={styles.fragment}>
    <div className={styles.rows}>
      {["NS-130", "NS-127"].map(id => <Row key={id} task={task(id)} state="selected"><Status task={task(id)} /></Row>)}
      <Row task={task("NS-119")}><Status task={task("NS-119")} /></Row>
    </div>
    <div className={styles.toolbar}>
      <span className={styles.count}>2 tasks selected</span><i className={styles.divider} />
      {button(<Check />, "Mark as complete", false)}
      <span className={styles.toolButton}>Status<ChevronDown className={styles.chevron} /></span>
      {button(<Flag />, "Set priority")}{button(<User />, "Assign to")}{button(<Tag />, "Set label")}{button(<Calendar />, "Set due date", false)}
      <i className={styles.divider} />
      <span className={styles.toolButton} data-hover>{button(<Archive />, "Archive selected", false)}<span className={styles.tooltip}>Archive selected</span></span>
      <span className={`${styles.toolButton} ${styles.danger}`}><Trash2 /></span>
      {button(<X />, "Clear selection", false)}
    </div>
  </div>;
}

// A subtask title in edit mode under its expanded parent: task-row.tsx focus ring and name-cell.tsx.
export function EditingSubtask() {
  return <div className={styles.fragment}>
    <div className={styles.rows}>
      <Row task={task("NS-139")}><Status task={task("NS-139")} /></Row>
      <Row task={task("NS-151")}><Status task={task("NS-151")} /></Row>
      <Row task={task("NS-152")} state="editing"><Status task={task("NS-152")} /></Row>
      <Row task={task("NS-142")}><Status task={task("NS-142")} /></Row>
    </div>
  </div>;
}

// Find task over the project Table: global-task-quick-open.tsx and task-selector-option-content.tsx.
export function FindTaskPreview() {
  const results = ["NS-142", "NS-134", "NS-151", "NS-173", "NS-158"].map(task);
  const listOf = (item: ProjectTask) => projectLists.find(list => list.tasks.includes(item))!;
  return <div className={styles.findScene}>
    <ProjectOrganizationPreview />
    <div className={styles.overlay} />
    <div className={styles.dialog} role="dialog" aria-label="Find task">
      <label className={styles.input}><Search /><span>retry<i className={styles.caret} /></span><X className={styles.end} /></label>
      <div className={styles.tabs}><span data-active>Active</span><span>Archived</span></div>
      <div className={styles.results}>
        {results.map((item, i) => {
          const list = listOf(item);
          return <div key={item.id} className={styles.result} data-selected={i === 0}>
            <span className={styles.resultName}><TaskRef task={item} /><span>{item.title}</span></span>
            <span className={styles.badge}><Circle style={{ color: list.name === "Backlog" ? undefined : list.color }} />{list.name}</span>
            <StatusIcon status={item.status} />
            <PriorityIcon priority={item.priority} />
          </div>;
        })}
      </div>
    </div>
  </div>;
}
