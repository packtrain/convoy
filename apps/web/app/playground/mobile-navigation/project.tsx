import { BookOpen, CircleDot, Radio, GitPullRequest, CircleCheck, Search } from "lucide-react";
import { SearchInput } from "@/components/custom/search-input";
import { EmptyState } from "@/components/custom/empty-state";
import { ThreadRow, Sender, TaskRow, section } from "./directory";
import { projects, people, type Conversation, type Detail, type Project, type SampleTask } from "./fixtures";

export type Tool = { kind: "Search" | "Watch Tower" | "Issues" | "Artifacts" | "Pull requests" | "Project settings" };
export function ProjectMark({ project }: { project: Project }) {
  if (project === "OS") return <span className="size-6 rounded-lg bg-[url(/favicon-96x96.png)] bg-cover" />;
  return (
    <span className="grid size-6 place-items-center rounded-lg bg-secondary text-foreground">
      <BookOpen size={14} />
    </span>
  );
}

export function ProjectScreen({
  screen,
  project,
  threads,
  tasks,
  query,
  search,
  open,
}: {
  screen: Tool;
  project: Project;
  threads: Conversation[];
  tasks: SampleTask[];
  query: string;
  search: (query: string) => void;
  open: (detail: Detail) => void;
}) {
  const find = (value: string) => value.toLowerCase().includes(query.trim().toLowerCase());
  const foundTasks =
    screen?.kind === "Issues"
      ? tasks.filter((item) => item.task.taskType.key === "bug")
      : tasks.filter((item) => find(item.id + " " + item.task.name));
  const foundThreads = threads.filter((item) => find(item.title + " " + item.agent + " " + (item.task ?? "")));
  const active = threads.filter((item) => item.status !== "completed");

  return (
    <>
      {screen.kind === "Search" && (
        <>
          <div className="p-4">
            <SearchInput
              autoFocus
              placeholder="Search tasks and threads"
              aria-label="Search tasks and threads"
              className="h-11"
              inputClassName="text-base"
              value={query}
              onChange={(event) => search(event.target.value)}
              showClearButton={!!query}
              onClear={() => search("")}
            />
          </div>
          {!foundTasks.length && !foundThreads.length && <EmptyState icon={Search} title="No results" />}
          {!!foundThreads.length && <h3 className={section}>Threads</h3>}
          {foundThreads.map((item) => (
            <ThreadRow key={item.id} thread={item} open={open} />
          ))}
        </>
      )}
      {(screen.kind === "Search" || screen.kind === "Issues") && (
        <>
          {!!foundTasks.length && <h3 className={section}>{screen.kind === "Issues" ? "Bug reports" : "Tasks"}</h3>}
          {foundTasks.map((item) => (
            <TaskRow key={item.id} item={item} open={open} />
          ))}
          {!foundTasks.length && screen.kind === "Issues" && <EmptyState icon={CircleDot} title="No issues" />}
        </>
      )}
      {screen.kind === "Artifacts" && (
        <>
          <h3 className={section}>Pinned</h3>
          <details className="mx-5 mt-3 rounded-xl border p-4" open>
            <summary className="cursor-pointer text-base font-semibold">
              {project === "OS" ? "Mobile release checklist" : "Quickstart outline"}
            </summary>
            <ul className="mt-4 list-disc space-y-2 pl-5">
              {(project === "OS"
                ? [
                    "Test filter changes in both views.",
                    "Check notification delivery on iOS.",
                    "Verify the composer with a hardware keyboard.",
                  ]
                : ["Create a project.", "Assign your first task.", "Start a thread."]
              ).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        </>
      )}
      {screen.kind === "Project settings" && (
        <>
          <h3 className={section}>General</h3>
          <div className="flex items-center gap-2 px-5 py-3 font-medium">
            <ProjectMark project={project} />
            {projects[project]}
            <span className="ml-auto text-muted-foreground">{project}</span>
          </div>
          <h3 className={section}>Members</h3>
          {Array.from(new Set(tasks.map((item) => item.owner))).map((owner) => (
            <div key={owner} className="flex items-center gap-3 px-5 py-2">
              <Sender author={owner} />
              {people[owner]}
              <span className="ml-auto text-muted-foreground">{owner === "Avery" ? "Admin" : "Member"}</span>
            </div>
          ))}
        </>
      )}
      {screen.kind === "Pull requests" &&
        (project === "OS" ? (
          <>
            <h3 className={section}>Open</h3>
            <div className="space-y-3 px-5 py-4">
              <p className="flex items-center gap-2 text-base font-semibold">
                <GitPullRequest className="text-success" size={18} /> Refine composer spacing #217
              </p>
              <p className="flex items-center gap-2 text-success">
                <CircleCheck size={16} /> All checks passed
              </p>
            </div>
            <h3 className={section}>Linked task</h3>
            {tasks
              .filter((item) => item.id === "OS-3412")
              .map((item) => (
                <TaskRow key={item.id} item={item} open={open} />
              ))}
          </>
        ) : (
          <EmptyState icon={GitPullRequest} title="No open pull requests" />
        ))}
      {screen.kind === "Watch Tower" && (
        <>
          <h3 className={section}>Active threads</h3>
          {active.map((item) => (
            <ThreadRow key={item.id} thread={item} open={open} />
          ))}
          {!active.length && <EmptyState icon={Radio} title="No active threads" />}
        </>
      )}
    </>
  );
}
