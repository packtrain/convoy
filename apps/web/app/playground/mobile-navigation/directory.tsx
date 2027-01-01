import {
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Bell,
  ListChecks,
  MessagesSquare,
  Pin,
  SlidersHorizontal,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { KanbanCard } from "@/components/blocks/tasks/kanban-card";
import { StatusIcon } from "@/components/blocks/tasks/task-table/badges";
import { EmptyState } from "@/components/custom/empty-state";
import { Status } from "@/lib/tasks/status";
import { cn } from "@/lib/utils";
import { AssistantAvatar } from "../assistants/assistant-avatar";
import { Choice, Picker } from "./pickers";
import { AgentIcon, ThreadState } from "./conversation";
import {
  labels,
  people,
  type List,
  type ListSelection,
  type Conversation,
  type Detail,
  type SampleTask,
  type Update,
} from "./fixtures";

export const scrollArea = "min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none]";
export const tabScrollArea = cn(
  scrollArea,
  "pb-[calc(4.5rem+var(--nav-inset))] scroll-pb-[calc(4.5rem+var(--nav-inset))]"
);
export const row = "flex min-h-12 w-full cursor-pointer items-center gap-3 px-5 text-left text-[15px] hover:bg-muted";
export const section = "px-5 pt-5 pb-1 text-xs font-semibold text-muted-foreground";

function Filters<T extends string>({
  choices,
  selected,
  select,
  children,
}: {
  choices: T[];
  selected: T;
  select: (value: T) => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b px-3 text-sm font-medium [scrollbar-width:none]">
      {choices.map((choice) => (
        <button
          key={choice}
          aria-pressed={selected === choice}
          onClick={() => select(choice)}
          className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center border-b-2 border-transparent px-2 text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:font-semibold aria-pressed:text-foreground"
        >
          {choice}
        </button>
      ))}
      {children}
    </div>
  );
}

export function Sender({ author }: Pick<Update, "author">) {
  if (author === "Codex" || author === "Claude Code") return <AgentIcon agent={author} />;
  return <AssistantAvatar portrait={author} className="size-9" />;
}

export function Notifications({
  updates,
  tasks,
  threads,
  open,
  markRead,
}: {
  updates: Update[];
  tasks: SampleTask[];
  threads: Conversation[];
  open: (item: Detail) => void;
  markRead: () => void;
}) {
  const [filter, select] = useState("All");
  const items = updates.filter(
    (item) => filter === "All" || (filter === "Unread" ? item.unread : item.action === "mentioned you")
  );
  return (
    <>
      <Filters choices={["All", "Unread", "Mentions"]} selected={filter} select={select}>
        <button
          title="Mark all as read"
          aria-label="Mark all as read"
          className="ml-auto grid size-11 cursor-pointer place-items-center rounded-xl text-muted-foreground hover:bg-muted disabled:opacity-30"
          disabled={!updates.some((item) => item.unread)}
          onClick={markRead}
        >
          <CheckCheck size={20} />
        </button>
      </Filters>
      <div key={filter} className={scrollArea}>
        {items.length === 0 && (
          <EmptyState icon={Bell} title={filter === "Mentions" ? "No mentions" : "You're all caught up"} />
        )}
        {["Today", "Yesterday"].map((day) => {
          const group = items.filter((item) => (item.time === "1d") === (day === "Yesterday"));
          if (!group.length) return null;
          return (
            <section key={day}>
              <h3 className={section}>{day}</h3>
              {group.map((item) => {
                const thread = threads.find((entry) => entry.id === item.id);
                const task = tasks.find((entry) => entry.id === item.id);
                const name =
                  item.author === "Codex" || item.author === "Claude Code" ? item.author : people[item.author];
                return (
                  <button key={item.id} onClick={() => open(item)} className={cn(row, "items-start py-3.5 pr-4")}>
                    <Sender author={item.author} />
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate text-[13px]">
                          <strong className="font-semibold text-foreground">{name}</strong> {item.action}
                        </span>
                        {item.time}
                        {item.unread && (
                          <span aria-label="Unread" role="img" className="size-2 rounded-full bg-foreground" />
                        )}
                      </span>
                      <span className="block text-[15px] leading-5 font-medium">
                        {thread?.title ?? task?.task.name}
                      </span>
                      <span className="block text-sm leading-5 text-muted-foreground">{item.message}</span>
                    </span>
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
    </>
  );
}

export function TaskList({
  tasks,
  open,
  lists,
  list,
  pickList,
}: {
  tasks: SampleTask[];
  open: (item: Detail) => void;
  lists: List[];
  list: ListSelection;
  pickList: (list: ListSelection) => void;
}) {
  const [filter, select] = useState("Active");
  const [filtering, setFiltering] = useState(false);
  const [collapsed, collapse] = useState<Status[]>([]);
  const visible = tasks.filter(
    (item) =>
      (list === "All" || item.list === list) &&
      (filter === "Done") === (item.task.status === Status.DONE) &&
      (filter !== "Mine" || item.owner === "Avery")
  );
  return (
    <>
      <div className="flex shrink-0 items-center justify-between px-5 pt-1 pb-1">
        <h2 className="text-[29px] leading-9 font-bold">Tasks</h2>
        <button
          className="flex min-h-11 cursor-pointer items-center gap-1.5 text-sm font-medium"
          aria-label={"Filters, " + filter}
          onClick={() => setFiltering(true)}
        >
          <SlidersHorizontal size={16} />
          {filter === "Active" ? "Filters" : filter}
        </button>
      </div>
      <Filters<ListSelection> choices={["All", ...lists]} selected={list} select={pickList} />
      {filtering && (
        <Picker title="Filters" close={() => setFiltering(false)}>
          {["Active", "Mine", "Done"].map((value) => (
            <Choice
              key={value}
              selected={filter === value}
              choose={() => {
                select(value);
                setFiltering(false);
              }}
            >
              {value}
            </Choice>
          ))}
        </Picker>
      )}
      <div key={filter + list} className={cn(tabScrollArea, "bg-muted/60 px-3.5")}>
        {!visible.length && (
          <EmptyState icon={ListChecks} title="No matching tasks" description="Choose another list or filter." />
        )}
        {[Status.IN_PROGRESS, Status.IN_REVIEW, Status.TODO, Status.DONE].map((status) => {
          const group = visible.filter((entry) => entry.task.status === status);
          if (!group.length) return null;
          const closed = collapsed.includes(status);
          return (
            <section key={status} className="pt-1">
              <button
                aria-expanded={!closed}
                className="flex min-h-12 w-full cursor-pointer items-center gap-2 px-1 text-sm font-semibold"
                onClick={() => collapse(closed ? collapsed.filter((item) => item !== status) : [...collapsed, status])}
              >
                <StatusIcon status={status} /> {status}
                <span className="font-normal text-muted-foreground">{group.length}</span>
                <ChevronDown size={16} className={cn("ml-auto text-muted-foreground", closed && "-rotate-90")} />
              </button>
              {!closed && (
                <div className="space-y-2.5">
                  {group.map(({ id, task, list, progress }) => (
                    <KanbanCard
                      key={id}
                      task={task}
                      className="edge-quiet rounded-xl py-1.5 [&_h4]:text-[15px] [&_h4]:leading-5 [&_h4]:font-semibold [&_[data-kanban-card-footer]]:mt-1"
                      label={{ name: list, color: labels[list] }}
                      hiddenTaskTableColumns={["dueDate"]}
                      presentation={{ hideStatus: true }}
                      subtaskProgress={progress ? { completed: progress, total: 5 } : undefined}
                      onClick={() => open({ kind: "Task", id })}
                    />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

export function ThreadRow({ thread, open }: { thread: Conversation; open: (item: Detail) => void }) {
  return (
    <button className={cn(row, "items-start py-4")} onClick={() => open({ kind: "Thread", id: thread.id })}>
      <AgentIcon agent={thread.agent} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 font-semibold">
          <span className="flex-1 truncate">{thread.title}</span>
          {thread.isPinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="text-xs font-normal text-muted-foreground">{thread.time}</span>
        </span>
        <span className="mt-1 line-clamp-2 text-sm text-muted-foreground">
          {thread.replies.at(-1) ?? thread.response}
        </span>
        <span className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {thread.agent}
          {thread.task && " · " + thread.task} <ThreadState thread={thread} />
        </span>
      </span>
    </button>
  );
}

export function ThreadList({ threads, open }: { threads: Conversation[]; open: (item: Detail) => void }) {
  const [filter, select] = useState("Active");
  const visible = threads.filter((thread) =>
    filter === "Pinned" ? thread.isPinned : (filter === "Done") === !!thread.isDone
  );
  return (
    <>
      <Filters choices={["Active", "Pinned", "Done"]} selected={filter} select={select} />
      <div key={filter} className={cn(tabScrollArea, "divide-y")}>
        {visible.map((thread) => (
          <ThreadRow key={thread.id} thread={thread} open={open} />
        ))}
        {!visible.length && <EmptyState icon={MessagesSquare} title="No matching threads" />}
      </div>
    </>
  );
}

export function TaskRow({ item, open }: { item: SampleTask; open: (item: Detail) => void }) {
  return (
    <button className={cn(row, "py-2")} onClick={() => open({ kind: "Task", id: item.id })}>
      <StatusIcon status={item.task.status} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {item.task.name}
        <span className="block text-xs text-muted-foreground">{item.id}</span>
      </span>
      <ChevronRight size={16} className="text-muted-foreground" />
    </button>
  );
}
