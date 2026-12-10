import { ChevronRight } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ActivitySkeleton, Property, PropertySkeleton } from "../pull-request-overview";

/** The description's lines while GitHub's read is on its way. */
export function DescriptionSkeleton() {
  return (
    <div aria-label="Loading description" className="space-y-2">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
    </div>
  );
}

/** The reader's breadcrumb header, then the Overview's title, description, Activity, and properties, until the issue loads. */
export function IssueReaderSkeleton() {
  return (
    <div aria-label="Loading issue" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="@container/issue-header flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <div className="flex flex-1 items-center gap-1.5 text-sm">
          <span className="text-muted-foreground">Issues</span>
          <ChevronRight className="size-3.5 text-muted-foreground" />
          <Skeleton className="h-4 w-28" />
        </div>
        {/* Close issue, Refresh, Open on GitHub. */}
        <Skeleton className="h-8 w-14 @xl/issue-header:w-32" />
        <Skeleton className="size-7" />
        <Skeleton className="size-7" />
      </header>
      <div className="@container min-h-0 flex-1 overflow-auto">
        <div className="mx-auto grid w-full max-w-6xl gap-12 px-4 pt-4 pb-6 @xl:px-8 @xl:pt-12 @4xl:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="min-w-0">
            <div className="flex h-7 items-center justify-between gap-3">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-7 w-20 rounded-md @4xl:hidden" />
            </div>
            <div className="mt-6">
              <DescriptionSkeleton />
            </div>
            <ActivitySkeleton />
          </div>
          <div className="hidden space-y-6 @4xl:block">
            {["Status", "Task", "Pull requests", "Assignees", "Labels"].map((label) => (
              <Property key={label} label={label}>
                <PropertySkeleton />
              </Property>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
