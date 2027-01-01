import { format, formatDistanceToNow } from "date-fns";
import { useId, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, ChevronRight, Repeat, Tag } from "lucide-react";
import { TaskTypeGlyph } from "@/components/blocks/tasks/task-ref-with-type";
import { TaskTagsEditor } from "@/components/blocks/tasks/task-detail-sidebar/task-tags-editor";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";
import { StatusIcon, PriorityIcon } from "@/components/blocks/tasks/task-table/badges";
import { Status } from "@/lib/tasks/status";
import { PRIORITIES } from "@/lib/tasks/constants";
import { cn } from "@/lib/utils";
import { AssistantAvatar } from "../assistants/assistant-avatar";
import { ThreadRow, Sender, section } from "./directory";
import {
  assignment,
  labels,
  people,
  projectLists,
  type Conversation,
  type Detail,
  type SampleTask,
  type Update,
} from "./fixtures";
import { Choice, Picker } from "./pickers";

type Field = "Status" | "Priority" | "Assignee" | "List" | "Type" | "Label" | "Due date" | "Repeat";

function Property({ name, edit, children }: { name: Field; edit: (name: Field) => void; children: ReactNode }) {
  return (
    <button
      className="grid min-h-11 w-full cursor-pointer grid-cols-[6rem_1fr_auto] items-center gap-2 rounded-lg text-left hover:bg-muted"
      onClick={() => edit(name)}
    >
      <span className="text-muted-foreground">{name}</span>
      <span className="grid grid-cols-[1.25rem_1fr] items-center gap-2 font-medium [&>:first-child]:justify-self-center">
        {children}
      </span>
      <ChevronRight className="text-muted-foreground" size={15} />
    </button>
  );
}

export function TaskDetail({
  current,
  threads,
  updates,
  open,
  save,
}: {
  current: SampleTask;
  threads: Conversation[];
  updates: Update[];
  open: (detail: Detail) => void;
  save: (task: SampleTask) => void;
}) {
  const [field, edit] = useState<Field>();
  const [expanded, setExpanded] = useState(false);
  const extraId = useId();
  const { task } = current;
  function update(next: SampleTask) {
    save(next);
    edit(undefined);
  }
  const linked = threads.filter((item) => item.task === current.id);
  return (
    <>
      <div className="space-y-4 px-5 py-5">
        <h3 className="text-2xl leading-8 font-semibold wrap-anywhere">{current.task.name}</h3>
        <div>
          <Property name="Status" edit={edit}>
            <StatusIcon status={current.task.status} />
            {current.task.status}
          </Property>
          <Property name="Priority" edit={edit}>
            <PriorityIcon priority={current.task.priority} />
            {current.task.priority}
          </Property>
          <Property name="Assignee" edit={edit}>
            <AssistantAvatar portrait={current.owner} className="size-5" />
            {people[current.owner]}
          </Property>
          <Property name="List" edit={edit}>
            <span className="size-2 rounded-full" style={{ backgroundColor: labels[current.list] }} />
            {current.list}
          </Property>
          <div hidden={!expanded} id={extraId}>
            <Property name="Type" edit={edit}>
              <TaskTypeGlyph taskType={task.taskType} />
              {task.taskType.name}
            </Property>
            <Property name="Label" edit={edit}>
              <Tag size={16} />
              {current.label}
            </Property>
            <Property name="Due date" edit={edit}>
              <CalendarDays size={16} />
              {task.dueDate === null ? "No due date" : format(task.dueDate, "MMM d, yyyy")}
            </Property>
            <Property name="Repeat" edit={edit}>
              <Repeat size={16} />
              {current.repeat}
            </Property>
            <div className="grid min-h-11 grid-cols-[6rem_minmax(0,1fr)] items-start gap-2 py-3">
              <span className="text-muted-foreground">Tags</span>
              <TaskTagsEditor tags={task.tags} onTagsChange={(tags) => save({ ...current, task: { ...task, tags } })} />
            </div>
            <div className="grid min-h-11 grid-cols-[6rem_1fr] items-center gap-2 text-muted-foreground">
              <span>Created</span>
              <span>
                by {task.createdByName} {formatDistanceToNow(task.createdAt, { addSuffix: true })}
              </span>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="h-px flex-1 bg-border" />
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={extraId}
              className="flex min-h-11 cursor-pointer items-center gap-1 rounded-lg px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Less" : "More"}
              <ChevronDown size={15} className={cn(expanded && "rotate-180")} />
            </button>
            <span className="h-px flex-1 bg-border" />
          </div>
        </div>
        {field && (
          <Picker title={field} close={() => edit(undefined)}>
            {field === "Status" &&
              [Status.TODO, Status.IN_PROGRESS, Status.IN_REVIEW, Status.DONE].map((status) => (
                <Choice
                  key={status}
                  selected={current.task.status === status}
                  choose={() => update({ ...current, task: { ...current.task, status } })}
                >
                  <StatusIcon status={status} />
                  {status}
                </Choice>
              ))}
            {field === "Priority" &&
              PRIORITIES.map((priority) => (
                <Choice
                  key={priority}
                  selected={current.task.priority === priority}
                  choose={() => update({ ...current, task: { ...current.task, priority } })}
                >
                  <PriorityIcon priority={priority} />
                  {priority}
                </Choice>
              ))}
            {field === "Assignee" &&
              (Object.keys(people) as (keyof typeof people)[]).map((owner) => (
                <Choice
                  key={owner}
                  selected={current.owner === owner}
                  choose={() => update({ ...current, owner, task: { ...current.task, assignee: assignment(owner) } })}
                >
                  <AssistantAvatar portrait={owner} className="size-6" />
                  {people[owner]}
                </Choice>
              ))}
            {field === "List" &&
              projectLists[current.project].map((list) => (
                <Choice key={list} selected={current.list === list} choose={() => update({ ...current, list })}>
                  <span className="size-3 rounded-full" style={{ backgroundColor: labels[list] }} />
                  {list}
                </Choice>
              ))}
            {field === "Type" &&
              BUILT_IN_TASK_TYPES.map((type) => (
                <Choice
                  key={type.key}
                  selected={type.key === task.taskType.key}
                  choose={() => update({ ...current, task: { ...task, taskType: type } })}
                >
                  <TaskTypeGlyph taskType={type} />
                  {type.name}
                </Choice>
              ))}
            {field === "Label" &&
              ["No label", "Usability", "Performance", "Accessibility"].map((label) => (
                <Choice key={label} selected={label === current.label} choose={() => update({ ...current, label })}>
                  {label}
                </Choice>
              ))}
            {field === "Repeat" &&
              ["Does not repeat", "Daily", "Weekly", "Monthly"].map((repeat) => (
                <Choice key={repeat} selected={repeat === current.repeat} choose={() => update({ ...current, repeat })}>
                  {repeat}
                </Choice>
              ))}
            {field === "Due date" && (
              <div className="px-5 pb-3">
                <input
                  type="date"
                  aria-label="Due date"
                  className="min-h-11 w-full rounded-lg border px-3 text-base dark:scheme-dark"
                  value={task.dueDate === null ? "" : format(task.dueDate, "yyyy-MM-dd")}
                  onChange={(event) => {
                    const date = event.currentTarget.value;
                    save({
                      ...current,
                      task: { ...task, dueDate: date ? new Date(date + "T12:00:00").getTime() : null },
                    });
                  }}
                />
                <button
                  className="min-h-11 cursor-pointer font-medium"
                  onClick={() => update({ ...current, task: { ...task, dueDate: null } })}
                >
                  Clear date
                </button>
              </div>
            )}
          </Picker>
        )}
        <p className="-mt-2 text-[15px] leading-6">{current.task.description}</p>
      </div>
      {linked.length > 0 && (
        <>
          <h3 className={cn(section, "border-t")}>Threads</h3>
          {linked.map((item) => (
            <ThreadRow key={item.id} thread={item} open={open} />
          ))}
        </>
      )}
      <h3 className={cn(section, "mt-3 border-t")}>Activity</h3>
      {updates
        .filter((item) => item.id === current.id)
        .map((item) => (
          <div key={item.id} className="flex items-start gap-3 px-5 py-3">
            <Sender author={item.author} />
            <p>
              <strong>{item.author}</strong>
              <br />
              {item.message}
            </p>
          </div>
        ))}
      {current.comments.map((text, i) => (
        <p key={i} className="px-5 py-3 whitespace-pre-wrap wrap-anywhere">
          <strong>You</strong>
          <br />
          {text}
        </p>
      ))}
      {!current.comments.length && !updates.some((item) => item.id === current.id) && (
        <p className="px-5 py-3 text-muted-foreground">No comments yet</p>
      )}
    </>
  );
}
