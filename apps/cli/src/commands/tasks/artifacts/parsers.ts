import type { OutputOptions } from "../../../lib/output.js";
import { readTextFile } from "../../../lib/text-input.js";
import { validateNoConflict } from "../parsers.js";

export interface ArtifactContentOptions extends OutputOptions {
  content?: string;
  contentFile?: string;
  clearContent?: boolean;
}

export interface ArtifactRunIdOptions {
  runId?: string;
  clearRunId?: boolean;
}

export function resolveArtifactContent(options: ArtifactContentOptions, allowClear: boolean): string | undefined {
  validateNoConflict(options.content !== undefined, options.contentFile !== undefined, "Cannot use --content and --content-file together");

  if (allowClear) {
    validateNoConflict(options.clearContent === true, options.content !== undefined, "Cannot use --content and --clear-content together");
    validateNoConflict(
      options.clearContent === true,
      options.contentFile !== undefined,
      "Cannot use --content-file and --clear-content together"
    );
  }

  if (options.content !== undefined) {
    return options.content;
  }

  if (options.contentFile !== undefined) {
    return readTextFile(options.contentFile, "content");
  }

  if (allowClear && options.clearContent === true) {
    return "";
  }

  return undefined;
}

export function validateRunIdOptions(options: ArtifactRunIdOptions): void {
  validateNoConflict(options.clearRunId === true, options.runId !== undefined, "Cannot use --run-id and --clear-run-id together");
}

/** The task from `<taskId>` or `--task`; undefined means the project's own artifacts. */
export function resolveTaskArgument(positional: string | undefined, option: string | undefined): string | undefined {
  validateNoConflict(positional !== undefined, option !== undefined, "Pass the task once: as <taskId> or with --task");
  const task = positional ?? option;
  // An empty "$TASK" must fail, not quietly mean the project.
  if (task !== undefined && task.trim() === "") throw new Error("The task is empty. Pass a task ID or ref, or leave it out for the project.");
  return task;
}

export interface ArtifactVisibilityOptions {
  private?: boolean;
  team?: boolean;
}

/** `--private` or `--team`, at most one (docs/specs/project-artifacts.md#cli). */
export function resolveVisibility(options: ArtifactVisibilityOptions): "private" | "team" | undefined {
  validateNoConflict(options.private === true, options.team === true, "Pass --private or --team, not both");
  return options.private ? "private" : options.team ? "team" : undefined;
}
