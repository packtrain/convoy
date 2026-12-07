// Odd segments between backticks are keys, drawn as keycaps. A segment that starts lowercase, with `#` or with `/` and a letter is a command, drawn as code.
export function Inline({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    i % 2 === 0 ? part
    : /^([a-z#]|\/[a-z])/.test(part) ? <code key={i} className="font-[family-name:var(--font-preview-mono)] text-[0.87em] whitespace-nowrap text-[#c6cad3]">{part}</code>
    : <kbd key={i} className="mx-px inline-flex h-[1.45em] min-w-[1.45em] items-center justify-center rounded-[5px] border border-white/15 bg-white/[0.05] px-1.5 align-[0.1em] font-[family-name:var(--font-preview-sans)] text-[0.8em] font-medium leading-none text-[#e3e5ea]">{part}</kbd>,
  );
}
