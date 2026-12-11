import { Skeleton } from "@/components/ui/skeleton";
import { TaskDescriptionEditorLoadingSkeleton } from "@/components/blocks/tasks/task-detail-sidebar";

const PROPERTY_ROWS = ["List", "Type", "Status", "Priority", "Label", "Assignee", "Threads", "Due date", "Repeat", "Tags", "Created"];

/** The loaded page's shape: breadcrumb header, title, Description, Resources and Subtasks, then the properties (right column from 56rem). */
export function TaskPageSkeleton() {
  return (
    <main aria-label="Loading task" className="@container flex h-svh min-h-0 flex-col bg-background">
      <div className="flex min-h-[41px] items-center justify-between border-b border-border px-4 py-1">
        <div className="flex items-center gap-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-3.5 w-14" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-6 w-28 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
        </div>
      </div>
      <div className="mx-auto grid w-full max-w-6xl gap-x-12 gap-y-6 px-4 pt-4 pb-6 max-md:pb-(--mobile-nav-clearance) @xl:px-8 @xl:pt-10 @4xl:grid-cols-[minmax(0,1fr)_20rem] @4xl:grid-rows-[auto_auto_1fr]">
        <div className="@4xl:col-start-1">
          <Skeleton className="h-7 w-2/3" />
        </div>
        <div className="@4xl:col-start-1">
          <h3 className="mb-2 text-sm font-medium text-foreground">Description</h3>
          <TaskDescriptionEditorLoadingSkeleton />
          <h3 className="mt-6 mb-2 text-sm font-medium text-foreground">Resources</h3>
          <Skeleton className="h-4 w-56" />
          <h3 className="mt-6 mb-4 text-sm font-medium text-foreground">Subtasks</h3>
          {/* Subtasks are a table from a 768px main column (task-detail-subtasks.tsx): one-column containers of 832–895px only. */}
          <div className="space-y-2 @min-[832px]:hidden @min-[896px]:block">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="space-y-2 rounded-lg border px-3 py-2.5">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-14" />
              </div>
            ))}
          </div>
          <div className="-mx-4 hidden divide-y border-t @min-[832px]:block @min-[896px]:hidden">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="flex h-9 items-center gap-3 px-4">
                <Skeleton className="size-4 rounded-full" />
                <Skeleton className="h-3.5 w-1/2" />
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-4 @4xl:col-start-2 @4xl:row-span-3 @4xl:row-start-1">
          <h3 className="text-sm font-medium text-foreground @4xl:hidden">Properties</h3>
          {PROPERTY_ROWS.map((label) => (
            <div key={label} className="flex h-5 items-center gap-4">
              <span className="w-24 text-sm text-muted-foreground">{label}</span>
              <Skeleton className="h-4 w-28" />
            </div>
          ))}
        </div>
        <div className="@4xl:col-start-1">
          <div className="-mt-2 space-y-3 border-t border-border pt-5">
            <h3 className="text-sm font-medium text-foreground">Activity</h3>
            <Skeleton className="h-4 w-64" />
          </div>
        </div>
      </div>
    </main>
  );
}
