import { Check, FileCode, FileText, Lock } from "lucide-react";
import type { ArtifactMentionItem } from "./use-artifact-mentions";

const SOURCE_HINT: Record<ArtifactMentionItem["source"], string | null> = { task: "Task", pinned: "Pinned", project: null };

/** One row's content in the `@` menu's Artifacts section. */
export function ArtifactMentionRow({ item }: { item: ArtifactMentionItem }) {
  const Icon = item.contentType === "html" ? FileCode : FileText;
  const hint = item.isAttached ? "Attached" : SOURCE_HINT[item.source];
  return (
    <>
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={item.name}>
        {item.name}
      </span>
      {item.isPrivate ? <Lock className="size-3.5 shrink-0" aria-label="Private" /> : null}
      {item.isAttached ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
      {hint ? <span className="shrink-0 text-xs text-muted-foreground">{hint}</span> : null}
    </>
  );
}
