"use client";

import { UNTITLED_ARTIFACT_NAME } from "@/lib/artifacts/hooks/use-artifact-name-autosave";

/** A project artifact's name as a large plain-text title above its doc (docs/specs/project-artifacts.md#artifacts-page). */
export function ArtifactTitleInput({
  value,
  onChange,
  disabled,
  autoFocus,
  onEnter,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  autoFocus: boolean;
  onEnter: () => void;
}) {
  return (
    // A textarea, so a long name wraps; a name is one line, so Enter and pasted newlines never add one.
    <textarea
      rows={1}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/[\r\n]+/g, " "))}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onEnter();
      }}
      disabled={disabled}
      autoFocus={autoFocus}
      placeholder={UNTITLED_ARTIFACT_NAME}
      aria-label="Title"
      className="field-sizing-content w-full resize-none bg-transparent text-3xl font-bold text-foreground outline-none placeholder:text-muted-foreground/60 disabled:cursor-default md:text-4xl"
    />
  );
}
