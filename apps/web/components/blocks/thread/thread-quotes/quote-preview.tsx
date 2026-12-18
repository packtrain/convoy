import { cn } from "@/lib/utils";

const CODE_OR_TABLE = /^(```|~~~|\|)/;
// Fences, table separator rows and blank lines would spend the three preview lines on syntax.
const PREVIEW_NOISE = /^\s*$|^(```|~~~)|^\|?[\s:|-]*-{3,}[\s:|-]*\|?$/;

/** A quote's text as the composer and a sent message show it: muted, three lines at most, syntax-only lines left out. */
export function QuotePreview({ text, mono }: { text: string; mono?: boolean }) {
  return (
    <span
      data-quote-preview=""
      className={cn("line-clamp-3 whitespace-pre-wrap text-sm leading-6 text-muted-foreground", (mono || CODE_OR_TABLE.test(text)) && "font-mono")}
    >
      {text.split("\n").filter((line) => !PREVIEW_NOISE.test(line)).join("\n")}
    </span>
  );
}

/** A `>` quote in a sent message, drawn as the composer's quote block. Spec: docs/specs/thread-selection-quote.md#in-a-sent-message. */
export function SentQuote({ text, first, last }: { text: string; first: boolean; last: boolean }) {
  return (
    <span data-quote-block="" className={cn("block border-l-2 border-muted-foreground/40 py-0.5 pl-2.5", !first && "mt-2", !last && "mb-2")}>
      <QuotePreview text={text} />
    </span>
  );
}
