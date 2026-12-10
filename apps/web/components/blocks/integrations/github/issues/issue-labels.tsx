"use client";

import { useEffect, useState } from "react";
import { useAction } from "convex/react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchablePicker, SearchablePickerItem } from "@/components/custom/searchable-picker";
import { Spinner } from "@/components/custom/spinner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ISSUE_FILTER_MAX_LABELS } from "@/convex/lib/contracts/github";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { Mark } from "../pull-request-assignees";
import type { IssueView } from "./issue-overview";
import type { LabelOption } from "./use-issue-list";

type Label = IssueView["labels"][number];
type Target = { projectId: Id<"projects">; repositoryId: string; number: number };
type Repository = { kind: "loading" } | { kind: "loaded"; labels: Label[] } | { kind: "error"; message: string };

/** The issue sidebar's Labels edit button: the repository's labels, checked when applied; a pick adds or removes one. */
export function IssueLabelsButton({
  target,
  labels,
  blocker,
  onConnect,
  onChange,
}: {
  target: Target;
  labels: Label[];
  /** Why the member can't change labels, or null. */
  blocker: string | null;
  /** Set without a Linked GitHub account: the button opens the connect popup instead. */
  onConnect?: () => void;
  /** GitHub's labels after the write. */
  onChange: (labels: Label[]) => void;
}) {
  const listLabels = useAction(api.integrations.github.labels.list);
  const update = useAction(api.integrations.github.labels.update);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Read once per open; the list rarely changes while the picker is up.
  const [repository, setRepository] = useState<Repository>({ kind: "loading" });
  // One write at a time: each answer replaces the whole list.
  const [pending, setPending] = useState(false);
  const { projectId, repositoryId, number } = target;
  useEffect(() => {
    if (!open) return;
    let live = true;
    listLabels({ projectId, repositoryId, number }).then(
      (all) => live && setRepository({ kind: "loaded", labels: all }),
      (error: unknown) => live && setRepository({ kind: "error", message: getErrorMessage(error, "Could not load the labels") })
    );
    return () => {
      live = false;
    };
  }, [open, projectId, repositoryId, number, listLabels]);

  const applied = new Set(labels.map((label) => label.name));
  // A label the repository no longer has still shows while applied, so it can be removed.
  const all = repository.kind === "loaded" ? [...repository.labels, ...labels.filter((label) => !repository.labels.some((known) => known.name === label.name))] : [];
  const shown = all.filter((label) => label.name.toLowerCase().includes(query.trim().toLowerCase()));
  const toggle = (label: Label) => {
    setOpen(false);
    setQuery("");
    setPending(true);
    update({ ...target, name: label.name, applied: !applied.has(label.name) })
      .then(onChange, (error: unknown) => showConvexErrorToast(error, "Could not change the labels"))
      .finally(() => setPending(false));
  };
  const button = (
    <Button variant="ghost" size="icon-sm" aria-label="Edit labels" title={blocker ? undefined : "Edit labels"} onClick={onConnect} disabled={blocker !== null || pending} className="-my-1.5 size-7">
      {pending ? <Spinner /> : <Pencil className="size-3.5" />}
    </Button>
  );
  // The span holds the reason: a disabled button takes no pointer events.
  if (blocker) return <span title={blocker}>{button}</span>;
  if (onConnect) return button;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
        if (next) setRepository({ kind: "loading" });
      }}
    >
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <SearchablePicker query={query} onQueryChange={setQuery} placeholder="Search labels..." clearLabel="Clear label search" listClassName="max-h-64">
          {shown.map((label) => (
            <SearchablePickerItem
              key={label.name}
              onClick={() => toggle(label)}
              aria-label={`${label.name}, ${applied.has(label.name) ? "applied" : "not applied"}`}
            >
              <Mark state={applied.has(label.name) ? "all" : "none"} />
              <span className="size-2.5 shrink-0 rounded-full" style={label.color ? { backgroundColor: `#${label.color}` } : undefined} />
              <span className="truncate">{label.name}</span>
            </SearchablePickerItem>
          ))}
          {repository.kind === "loaded" ? (
            shown.length ? null : <div className="px-2 py-2.5 text-sm text-muted-foreground">No labels found.</div>
          ) : (
            <p role="status" className="px-2 py-2.5 text-sm text-muted-foreground">
              {repository.kind === "loading" ? "Loading labels…" : repository.message}
            </p>
          )}
        </SearchablePicker>
      </PopoverContent>
    </Popover>
  );
}

/** The labels filter's checkboxes, up to ISSUE_FILTER_MAX_LABELS picks; shared by the Issues page and the reader's browser pane. */
export function IssueLabelFilterItems({ options, selected, onChange }: { options: LabelOption[]; selected: string[]; onChange: (labels: string[] | undefined) => void }) {
  const has = (name: string) => selected.some((picked) => picked.toLowerCase() === name.toLowerCase());
  const full = selected.length >= ISSUE_FILTER_MAX_LABELS;
  return (
    <>
      {full ? <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Up to {ISSUE_FILTER_MAX_LABELS} labels</DropdownMenuLabel> : null}
      {options.length ? (
        options.map((label) => (
          <DropdownMenuCheckboxItem
            key={label.name.toLowerCase()}
            checked={has(label.name)}
            disabled={full && !has(label.name)}
            // Picking several stays in the menu, as they narrow together.
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) => {
              const next = checked ? [...selected, label.name] : selected.filter((name) => name.toLowerCase() !== label.name.toLowerCase());
              onChange(next.length ? next : undefined);
            }}
          >
            <span className="size-2.5 shrink-0 rounded-full bg-muted-foreground" style={label.color ? { backgroundColor: `#${label.color}` } : undefined} />
            <span className="truncate">{label.name}</span>
          </DropdownMenuCheckboxItem>
        ))
      ) : (
        <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels on these issues</p>
      )}
    </>
  );
}
