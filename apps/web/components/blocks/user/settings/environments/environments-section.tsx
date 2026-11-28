"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { HardDrive, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/custom/empty-state";
import { cn } from "@/lib/utils";
import { AddEnvironmentDialog, DeleteEnvironmentDialog, RenameEnvironmentDialog } from "./environment-dialogs";

type Environment = FunctionReturnType<typeof api.cli.environments.listMine>[number];

function presence({ isOnline, lastSeenAt }: Environment) {
  if (isOnline) return { online: true, label: "Online" };
  if (lastSeenAt === undefined) return { online: false, label: "Never connected" };
  return { online: false, label: `Last seen ${formatDistanceToNow(lastSeenAt, { addSuffix: true })}` };
}

function EnvironmentRow({ environment, onRename, onDelete }: { environment: Environment; onRename: () => void; onDelete: () => void }) {
  const { online, label } = presence(environment);
  const projects = environment.projectCount === 1 ? "1 project set up" : `${environment.projectCount} projects set up`;
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn("size-2 shrink-0 rounded-full", online ? "bg-green-500" : "bg-muted-foreground/40")}
            aria-label={online ? "Online" : "Offline"}
          />
          <span className="truncate text-sm font-medium text-foreground">{environment.name}</span>
          <Badge variant="secondary" className="h-4 px-1 text-[10px] font-normal capitalize">{environment.mode}</Badge>
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {environment.hostname ?? "Unknown machine"} · {label} · {projects}
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer" aria-label={`Environment options for ${environment.name}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem onSelect={onRename}><Pencil className="size-3.5" />Rename</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 className="size-3.5" />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Same height as an EnvironmentRow: dot + name line over the detail line. */
function EnvironmentsLoading() {
  return (
    <div className="space-y-2" aria-label="Loading environments">
      {[0, 1].map((value) => (
        <div key={value} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-64" />
          </div>
          <Skeleton className="size-7 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/** Settings → Environments: the user's enrolled machines across organizations. Spec: docs/specs/cli-user-environments.md#settings */
export function EnvironmentsSection() {
  const environments = useQuery(api.cli.environments.listMine, {});
  const [adding, setAdding] = useState(false);
  const [toRename, setToRename] = useState<Environment | null>(null);
  const [toDelete, setToDelete] = useState<Environment | null>(null);

  return (
    <div className="min-w-0 space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Environments</h2>
        <p className="text-sm text-muted-foreground">Machines you enrolled. Each runs your threads in every organization.</p>
      </div>

      {environments?.length ? (
        <Button variant="outline" size="sm" className="cursor-pointer" onClick={() => setAdding(true)}>
          <Plus className="size-4" />Add environment
        </Button>
      ) : null}

      {environments === undefined ? <EnvironmentsLoading /> : environments.length === 0 ? (
        <EmptyState
          icon={HardDrive}
          title="No environments"
          description="Enroll a laptop, dev box, VM or container once. It then runs your threads without registering each project by hand."
          action={
            <Button variant="secondary" className="cursor-pointer" onClick={() => setAdding(true)}>
              <Plus className="size-4" />Add environment
            </Button>
          }
        />
      ) : (
        <div className="space-y-2">
          {environments.map((environment) => (
            <EnvironmentRow
              key={environment._id}
              environment={environment}
              onRename={() => setToRename(environment)}
              onDelete={() => setToDelete(environment)}
            />
          ))}
        </div>
      )}

      <AddEnvironmentDialog open={adding} onOpenChange={setAdding} />
      <RenameEnvironmentDialog environment={toRename} onClose={() => setToRename(null)} />
      <DeleteEnvironmentDialog environment={toDelete} onClose={() => setToDelete(null)} />
    </div>
  );
}
