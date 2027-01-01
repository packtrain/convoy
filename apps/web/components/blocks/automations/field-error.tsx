/** A field's error, shown after a Save attempt; the page scrolls to the first and focuses `field`, or the message. */
export function FieldError({ id, field, problem }: { id?: string; field?: string; problem: string | null }) {
  return problem ? (
    <p id={id} data-automation-error data-field={field} tabIndex={-1} className="text-xs text-destructive outline-none">
      {problem}
    </p>
  ) : null;
}
