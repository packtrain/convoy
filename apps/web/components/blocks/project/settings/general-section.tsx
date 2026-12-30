"use client";

import { useEffect, useRef, useState } from "react";
import { useForm, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod/v3";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Doc } from "@/convex/_generated/dataModel";
import { toast } from "sonner";
import { showConvexErrorToast } from "@/lib/errors";

import { ActionButton } from "@/components/custom/action-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Form } from "@/components/ui/form";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InfoPopover } from "@/components/custom/info-popover";
import { FormFieldExt } from "@/components/custom/form-field-ext";
import { ColorPicker } from "@/components/custom/color-picker";
import { SettingsActions } from "@/components/custom/settings-layout";
import { cn } from "@/lib/utils";
import { BACKLOG_SYSTEM_LIST, getDefaultViewListId, type DefaultListId } from "@/lib/task-lists/system-lists";
import { useActiveTaskListResults, type TaskListResultsController } from "@/components/blocks/project/task-lists/use-task-list-results";
import { useDevSetting } from "@/lib/dev-mode/use-dev-mode";
import {
  BOARD_GROUP_BY_OPTIONS,
  resolveDefaultView,
  type BoardGroupBy,
  type BoardRowGroupBy,
  type ListGroupBy,
} from "@/lib/navigation";

// ============================================================================
// Form Schema
// ============================================================================

const AUTO_ARCHIVE_OPTIONS = ["never", "30", "90", "180", "365", "custom"] as const;

/** The days a custom entry means, or null when it is not a whole number of 1 or more. */
function parseCustomDays(value: string): number | null {
  const days = Number(value);
  return /^\d+$/.test(value.trim()) && Number.isSafeInteger(days) && days > 0 ? days : null;
}

const generalFormSchema = z.object({
  name: z
    .string()
    .min(2, { message: "Name must be at least 2 characters." })
    .refine((val) => val.trim() === val, {
      message: "No leading or trailing spaces allowed.",
    }),
  description: z.string().optional(),
  color: z.string().nullable(),
  showArtifactsCount: z.boolean(),
  // Undefined only on a broken project; both values come from the selects below.
  defaultListId: z.custom<DefaultListId | undefined>(),
  defaultViewListId: z.custom<DefaultListId | undefined>(),
  defaultViewMode: z.enum(["list", "board"]),
  // Values only come from the selects below.
  defaultListGroupBy: z.custom<ListGroupBy>(),
  defaultBoardGroupBy: z.custom<BoardGroupBy>(),
  defaultBoardRowGroupBy: z.custom<BoardRowGroupBy>(),
  autoArchiveAfter: z.enum(AUTO_ARCHIVE_OPTIONS),
  // Read only while `autoArchiveAfter` is "custom".
  autoArchiveCustomDays: z.string(),
}).refine((data) => data.autoArchiveAfter !== "custom" || parseCustomDays(data.autoArchiveCustomDays) !== null, {
  path: ["autoArchiveCustomDays"],
  message: "Enter a whole number of days, 1 or more.",
});

type GeneralFormValues = z.infer<typeof generalFormSchema>;

function toDefaultViewFields(project: Doc<"projects"> | null | undefined) {
  const { viewMode, listGroupBy, boardGroupBy, boardRowGroupBy } = resolveDefaultView(project);
  return {
    defaultViewMode: viewMode,
    defaultListGroupBy: listGroupBy,
    defaultBoardGroupBy: boardGroupBy,
    defaultBoardRowGroupBy: boardRowGroupBy,
  };
}

function toAutoArchiveFields(days: number | undefined): Pick<GeneralFormValues, "autoArchiveAfter" | "autoArchiveCustomDays"> {
  if (days === undefined) return { autoArchiveAfter: "never", autoArchiveCustomDays: "" };
  const preset = AUTO_ARCHIVE_OPTIONS.find((option) => option === String(days));
  return { autoArchiveAfter: preset ?? "custom", autoArchiveCustomDays: preset ? "" : String(days) };
}

/** null means never. */
function toAutoArchiveDays({ autoArchiveAfter, autoArchiveCustomDays }: GeneralFormValues): number | null {
  if (autoArchiveAfter === "never") return null;
  return autoArchiveAfter === "custom" ? parseCustomDays(autoArchiveCustomDays) : Number(autoArchiveAfter);
}

const autoArchiveLabel = (value: GeneralFormValues["autoArchiveAfter"]) =>
  value === "never" ? "Never" : value === "custom" ? "Custom" : `${value} days`;

const groupByLabel = (value: ListGroupBy) =>
  BOARD_GROUP_BY_OPTIONS.find((option) => option.value === value)?.label;

const DURATION_OPTIONS = [
  { value: "1month", label: "1 month" },
  { value: "3months", label: "3 months" },
  { value: "6months", label: "6 months" },
  { value: "1year", label: "1 year" },
];

const durationLabel = (value: string) =>
  DURATION_OPTIONS.find((option) => option.value === value)?.label;

// ============================================================================
// Props
// ============================================================================

interface GeneralSectionProps {
  project: Doc<"projects"> | null | undefined;
  onSaved?: () => void;
  onAliasChanged?: (newAlias: string) => void;
  canEdit?: boolean;
}

// ============================================================================
// Component
// ============================================================================

export function GeneralSection({ project, ...props }: GeneralSectionProps) {
  // Loading state when project is loading
  if (project === undefined) {
    return (
      <div className="space-y-6" aria-label="Loading workspace settings">
        <div className="space-y-8">
          <div className="space-y-4">
            <Skeleton className="h-4 w-24 rounded-sm" />
            <div className="flex gap-2">
              <Skeleton className="size-9 rounded-md" />
              <Skeleton className="h-9 flex-1 rounded-md" />
            </div>
            <Skeleton className="h-24 w-full rounded-md" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-4 w-28 rounded-sm" />
            <Skeleton className="h-9 w-full rounded-md" />
          </div>
        </div>
      </div>
    );
  }

  // No project selected
  if (project === null) {
    return (
      <p className="text-sm text-muted-foreground">No workspace selected.</p>
    );
  }

  // Mounted with the project: a Radix Select whose value changes while it mounts reports "" as the user's pick.
  return <GeneralForm key={project._id} project={project} {...props} />;
}

function GeneralForm({ project, onSaved, onAliasChanged, canEdit = true }: GeneralSectionProps & { project: Doc<"projects"> }) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const showAutomationStubs = useDevSetting("extraProjectSettings");
  const updateProject = useMutation(api.projects.core.update);
  const updateAlias = useMutation(api.projects.core.updateAlias);
  const setDefaultLists = useMutation(api.tasks.lists.setDefaults);
  const lists = useActiveTaskListResults(project._id);

  // Alias state (managed separately from form, saved by the same Save)
  const [alias, setAlias] = useState(project.alias);

  const form = useForm<GeneralFormValues>({
    resolver: zodResolver(generalFormSchema),
    defaultValues: {
      name: project.name,
      description: project.description ?? "",
      color: project.color ?? null,
      showArtifactsCount: project.showArtifactsCount ?? true,
      defaultListId: project.defaultListId,
      defaultViewListId: getDefaultViewListId(project),
      ...toDefaultViewFields(project),
      ...toAutoArchiveFields(project.autoArchiveDays),
    },
  });

  // Reset form when project changes
  useEffect(() => {
    form.reset({
      name: project.name,
      description: project.description ?? "",
      color: project.color ?? null,
      showArtifactsCount: project.showArtifactsCount ?? true,
      defaultListId: project.defaultListId,
      defaultViewListId: getDefaultViewListId(project),
      ...toDefaultViewFields(project),
      ...toAutoArchiveFields(project.autoArchiveDays),
    });
    setAlias(project.alias);
  }, [project, form]);

  const handleAliasChange = (value: string) => {
    const formatted = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    setAlias(formatted.slice(0, 5));
  };

  const isAliasValid = /^[A-Z][A-Z0-9]{1,4}$/.test(alias);
  const isAliasDirty = alias !== project.alias;

  const saveFields = async (data: GeneralFormValues) => {
    const autoArchiveDays = toAutoArchiveDays(data);
    // Only what changed, so saving another field keeps a newer pick from someone else.
    const changedLists = {
      ...(data.defaultListId !== project.defaultListId && { defaultListId: data.defaultListId }),
      ...(data.defaultViewListId !== getDefaultViewListId(project) && { defaultViewListId: data.defaultViewListId }),
    };
    if (Object.keys(changedLists).length > 0) {
      await setDefaultLists({ projectId: project._id, ...changedLists });
    }
    await updateProject({
      id: project._id,
      name: data.name,
      description: data.description?.trim() || undefined,
      color: data.color, // null means "clear color", string means "set color"
      showArtifactsCount: data.showArtifactsCount,
      defaultViewMode: data.defaultViewMode,
      defaultListGroupBy: data.defaultListGroupBy,
      defaultBoardGroupBy: data.defaultBoardGroupBy,
      defaultBoardRowGroupBy: data.defaultBoardRowGroupBy,
      // Sent only when changed, so saving another field keeps a newer interval from someone else.
      ...(autoArchiveDays !== (project.autoArchiveDays ?? null) && { autoArchiveDays }),
    });
    toast.success("Workspace settings updated");
  };

  // One Save covers the form fields and the project key.
  const handleSubmit = async (data: GeneralFormValues) => {
    setIsSubmitting(true);
    try {
      if (form.formState.isDirty) {
        await saveFields(data);
      }
      if (isAliasDirty && isAliasValid) {
        await updateAlias({ id: project._id, alias });
        toast.success("Workspace key updated");
        onAliasChanged?.(alias);
      }
      onSaved?.();
    } catch (error) {
      console.error("Failed to update workspace:", error);
      showConvexErrorToast(error, "Failed to update workspace settings");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Set while the select closes after Custom was picked, so focus goes to the days field.
  const customPicked = useRef(false);
  const color = form.watch("color");
  const boardColumns = form.watch("defaultBoardGroupBy");
  const autoArchiveAfter = form.watch("autoArchiveAfter");
  const customDaysError = autoArchiveAfter === "custom" ? form.formState.errors.autoArchiveCustomDays?.message : undefined;

  return (
    <div className="space-y-6">
      {!canEdit && (
        <div className="rounded-lg border border-info/40 bg-info-soft p-3">
          <p className="text-sm text-info-foreground">
            Only Workspace Admins can edit workspace settings.
          </p>
        </div>
      )}

      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(handleSubmit)}
          className="space-y-8"
        >
          {/* Name, Description, Color */}
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Workspace name</Label>
              <div className="flex gap-2">
                <ColorPicker
                  value={color}
                  onChange={(c) => form.setValue("color", c, { shouldDirty: true })}
                  palette="extended"
                  disabled={isSubmitting || !canEdit}
                />
                <FormFieldExt
                  control={form.control}
                  name="name"
                  className="flex-1"
                  render={({ field }) => (
                    <Input
                      placeholder="Enter workspace name"
                      {...field}
                      disabled={isSubmitting || !canEdit}
                    />
                  )}
                />
              </div>
            </div>

            <FormFieldExt
              control={form.control}
              name="description"
              label="Description"
              render={({ field }) => (
                <Textarea
                  placeholder="What is this workspace about?"
                  rows={3}
                  {...field}
                  disabled={isSubmitting || !canEdit}
                />
              )}
            />

            <DefaultListRow label="Default task list" help="New tasks go here when no list is chosen." control={form.control} name="defaultListId" lists={lists} disabled={isSubmitting || !canEdit} />

            <DefaultListRow label="Default view list" help="The list you see when you open the workspace." control={form.control} name="defaultViewListId" lists={lists} disabled={isSubmitting || !canEdit} />

            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Default view</Label>
                <p className="text-sm text-muted-foreground">
                  The view this workspace opens with.
                </p>
              </div>
              <FormFieldExt
                control={form.control}
                name="defaultViewMode"
                className="shrink-0"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={isSubmitting || !canEdit}>
                    <SelectTrigger aria-label="Default view" variant="badge">
                      <SelectValue>{field.value === "board" ? "Board" : "List"}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="list">List</SelectItem>
                      <SelectItem value="board">Board</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </div>

            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Default list grouping</Label>
                <p className="text-sm text-muted-foreground">
                  How the list view groups tasks.
                </p>
              </div>
              <FormFieldExt
                control={form.control}
                name="defaultListGroupBy"
                className="shrink-0"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={isSubmitting || !canEdit}>
                    <SelectTrigger aria-label="Default list grouping" variant="badge">
                      <SelectValue>{field.value === "none" ? "No grouping" : `by ${groupByLabel(field.value)}`}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No grouping</SelectItem>
                      {BOARD_GROUP_BY_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>

            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Default board grouping</Label>
                <p className="text-sm text-muted-foreground">
                  Columns and rows of the Board view.
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <FormFieldExt
                  control={form.control}
                  name="defaultBoardGroupBy"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => {
                        // Like the board: choosing the rows dimension swaps the axes.
                        if (value === form.getValues("defaultBoardRowGroupBy")) {
                          form.setValue("defaultBoardRowGroupBy", field.value, { shouldDirty: true });
                        }
                        field.onChange(value);
                      }}
                      disabled={isSubmitting || !canEdit}
                    >
                      <SelectTrigger aria-label="Default board columns" variant="badge">
                        <SelectValue>{`Columns by ${groupByLabel(field.value)}`}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {BOARD_GROUP_BY_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <FormFieldExt
                  control={form.control}
                  name="defaultBoardRowGroupBy"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange} disabled={isSubmitting || !canEdit}>
                      <SelectTrigger aria-label="Default board rows" variant="badge">
                        <SelectValue>{field.value === "none" ? "No rows" : `Rows by ${groupByLabel(field.value)}`}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No rows</SelectItem>
                        {BOARD_GROUP_BY_OPTIONS.filter((option) => option.value !== boardColumns).map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
            </div>

            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Show resource count in task list</Label>
                <p className="text-sm text-muted-foreground">
                  Display a paperclip with the number of attachments and artifacts after the task name.
                </p>
              </div>
              <FormFieldExt
                control={form.control}
                name="showArtifactsCount"
                className="shrink-0"
                render={({ field }) => (
                  <Switch
                    aria-label="Show resource count in task list"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    disabled={isSubmitting || !canEdit}
                    className="cursor-pointer"
                  />
                )}
              />
            </div>

            <div className={cn("flex items-start justify-between gap-4", autoArchiveAfter === "custom" && "max-sm:flex-col max-sm:gap-2")}>
              <div className="space-y-1">
                <div className="flex items-start gap-1">
                  <Label>Auto-archive closed tasks after</Label>
                  {/* Pulled in, so the button adds no height to a 14px label line. */}
                  <span className="-my-[3px] flex">
                    <InfoPopover label="About auto-archive">
                      Tasks that are already closed count too. Some older tasks have no closing date. Archive those by hand.
                    </InfoPopover>
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  Moves Done and Canceled tasks to Archived once a day, including any open subtasks.
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 max-sm:items-start">
                <div className="flex items-center gap-2">
                  <FormFieldExt
                    control={form.control}
                    name="autoArchiveAfter"
                    render={({ field }) => (
                      <Select
                        value={field.value}
                        // Typing on the closed select picks without closing a menu.
                        onOpenChange={(open) => { if (open) customPicked.current = false; }}
                        onValueChange={(value) => {
                          customPicked.current = value === "custom";
                          // Custom starts from the interval it replaces.
                          if (value === "custom" && field.value !== "custom" && field.value !== "never") {
                            form.setValue("autoArchiveCustomDays", field.value, { shouldDirty: true });
                          }
                          // Hidden days would keep the form dirty.
                          if (value !== "custom") form.resetField("autoArchiveCustomDays");
                          field.onChange(value);
                        }}
                        disabled={isSubmitting || !canEdit}
                      >
                        <SelectTrigger aria-label="Auto-archive closed tasks after" variant="badge">
                          <SelectValue>{autoArchiveLabel(field.value)}</SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          onCloseAutoFocus={(event) => {
                            if (!customPicked.current) return;
                            customPicked.current = false;
                            event.preventDefault();
                            form.setFocus("autoArchiveCustomDays", { shouldSelect: true });
                          }}
                        >
                          {AUTO_ARCHIVE_OPTIONS.map((option) => (
                            <SelectItem key={option} value={option}>{autoArchiveLabel(option)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                  {autoArchiveAfter === "custom" && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Input
                        {...form.register("autoArchiveCustomDays")}
                        aria-label="Days before closed tasks are archived"
                        aria-invalid={customDaysError !== undefined}
                        aria-describedby={customDaysError && "auto-archive-days-error"}
                        inputMode="numeric"
                        className="h-7 w-16 text-foreground"
                        disabled={isSubmitting || !canEdit}
                      />
                      days
                    </div>
                  )}
                </div>
                {customDaysError && (
                  <p id="auto-archive-days-error" role="alert" className="text-xs text-destructive">{customDaysError}</p>
                )}
              </div>
            </div>

            {showAutomationStubs && <AutomationStubRows disabled={isSubmitting || !canEdit} />}
          </div>

          <Separator />

          {/* Identifier / Project Key */}
          <div>
            <div className="space-y-2">
              <Label htmlFor="project-alias">Workspace key</Label>
              <div className="flex gap-2 items-center">
                <Input
                  id="project-alias"
                  value={alias}
                  onChange={(e) => handleAliasChange(e.target.value)}
                  placeholder="ABC"
                  maxLength={5}
                  className="w-24 font-mono uppercase"
                  disabled={isSubmitting || !canEdit}
                />
                <div className="flex-1 flex items-center">
                  <span className="text-sm text-muted-foreground">
                    Task IDs will look like:{" "}
                    <span className="font-mono font-medium text-foreground">
                      {alias || "ABC"}-123
                    </span>
                  </span>
                </div>
              </div>
              {alias && !isAliasValid && (
                <p className="text-xs text-destructive">
                  Must be 2-5 characters, start with a letter, uppercase only.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-warning/40 bg-warning-soft p-3 mt-3">
              <p className="text-xs text-warning-foreground">
                <strong>Warning:</strong> Changing the workspace key will affect all
                existing task references.
              </p>
            </div>
          </div>

          <SettingsActions>
            <ActionButton
              type="submit"
              busy={isSubmitting}
              disabled={
                !canEdit ||
                (!form.formState.isDirty && !isAliasDirty) ||
                (isAliasDirty && !isAliasValid)
              }
              showIcon={false}
            >
              Save
            </ActionButton>
          </SettingsActions>
        </form>
      </Form>
    </div>
  );
}

/** One default-list setting: Backlog or any active List (docs/specs/task-lists.md#default-lists). */
function DefaultListRow({ label, help, control, name, lists, disabled }: {
  label: string;
  help: string;
  control: Control<GeneralFormValues>;
  name: "defaultListId" | "defaultViewListId";
  lists: TaskListResultsController;
  disabled: boolean;
}) {
  const options: { id: DefaultListId; name: string }[] = [
    { id: BACKLOG_SYSTEM_LIST.key, name: BACKLOG_SYSTEM_LIST.name },
    ...lists.results.map((list) => ({ id: list._id, name: list.name })),
  ];
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <Label>{label}</Label>
        <p className="text-sm text-muted-foreground">{help}</p>
      </div>
      <FormFieldExt
        control={control}
        name={name}
        className="min-w-0 shrink-0"
        render={({ field }) => (
          // Radix reports "" when the picked List leaves the options, which is not a pick.
          <Select value={field.value ?? ""} onValueChange={(value) => value && field.onChange(value)} disabled={disabled || lists.isLoading}>
            <SelectTrigger aria-label={label} variant="badge">
              <SelectValue>
                <span className="max-w-48 truncate">
                  {options.find((option) => option.id === field.value)?.name ?? (lists.isLoading ? <Skeleton className="h-3 w-12" /> : "Choose a list")}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      />
    </div>
  );
}

// Placeholders behind the Extra project settings dev setting: local state, never saved.
function AutomationStubRows({ disabled }: { disabled: boolean }) {
  const [closeStale, setCloseStale] = useState(true);
  const [staleAfter, setStaleAfter] = useState("6months");
  const [staleStatus, setStaleStatus] = useState("canceled");

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label>Auto-close stale tasks</Label>
          <p className="text-sm text-muted-foreground">
            Close tasks that have not been updated for the set time.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {closeStale && (
            <>
              <Select value={staleAfter} onValueChange={setStaleAfter} disabled={disabled}>
                <SelectTrigger aria-label="Close stale tasks after" variant="badge">
                  <SelectValue>{`After ${durationLabel(staleAfter)}`}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {DURATION_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={staleStatus} onValueChange={setStaleStatus} disabled={disabled}>
                <SelectTrigger aria-label="Stale tasks status" variant="badge">
                  <SelectValue>{staleStatus === "done" ? "Set to Done" : "Set to Canceled"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="canceled">Canceled</SelectItem>
                  <SelectItem value="done">Done</SelectItem>
                </SelectContent>
              </Select>
            </>
          )}
          <Switch
            aria-label="Auto-close stale tasks"
            checked={closeStale}
            onCheckedChange={setCloseStale}
            disabled={disabled}
            className="cursor-pointer"
          />
        </div>
      </div>
    </>
  );
}
