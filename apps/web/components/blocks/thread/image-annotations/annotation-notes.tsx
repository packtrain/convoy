import type { ImageAnnotation } from "@/convex/lib/contracts/validators";
import { cn } from "@/lib/utils";
import { INK } from "./model";

/** A sent message's numbered comments, one list per annotated image, so a reader needn't open the picture. */
export function AnnotationNotes({ attachments, className }: { attachments: { annotation?: ImageAnnotation }[]; className?: string }) {
  const groups = new Map<string, ImageAnnotation>();
  for (const { annotation } of attachments) {
    if (annotation && !groups.has(annotation.group)) groups.set(annotation.group, annotation);
  }
  const lists = [...groups.values()].map((a) => ({ group: a.group, notes: a.marks.flatMap((m) => (m.kind === "note" ? [m] : [])) })).filter((l) => l.notes.length);
  if (!lists.length) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {lists.map(({ group, notes }) => (
        <ol key={group} aria-label="Image notes" className="space-y-1 text-sm">
          {notes.map((m) => (
            <li key={m.n} className="flex gap-2">
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: INK }}>
                {m.n}
              </span>
              <span className={cn("min-w-0 break-words", !m.comment && "text-muted-foreground")}>{m.comment || "No comment"}</span>
            </li>
          ))}
        </ol>
      ))}
    </div>
  );
}
