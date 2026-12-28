/** Code-block languages both artifact editors offer, aliases included; a fence with any other language shows as plain text. */
export const codeBlockLanguages = {
  txt: "Plain text",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TypeScript React",
  js: "JavaScript",
  jsx: "JavaScript React",
  json: "JSON",
  html: "HTML",
  css: "CSS",
  python: "Python",
  py: "Python",
  go: "Go",
  rust: "Rust",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  bash: "Bash",
  sh: "Shell",
  shell: "Shell",
  md: "Markdown",
  mermaid: "Mermaid",
} as const;

type CodeBlockLanguage = keyof typeof codeBlockLanguages;

/** One picker option per label: the first key that has it. */
export const codeBlockLanguageOptions = Object.entries(codeBlockLanguages).filter(
  ([, label], index, entries) => entries.findIndex(([, other]) => other === label) === index
) as Array<[CodeBlockLanguage, string]>;

/** Whether a fence's language is Mermaid, in any case (`Mermaid`, `MERMAID`). */
export const isMermaidLanguage = (language: unknown) => typeof language === "string" && language.toLowerCase() === "mermaid";

/** A fence's picker option and label, or null for a language not in the list. */
export function codeBlockLanguageOption(language: string): { value: CodeBlockLanguage; label: string } | null {
  if (isMermaidLanguage(language)) return { value: "mermaid", label: codeBlockLanguages.mermaid };
  if (!Object.hasOwn(codeBlockLanguages, language)) return null;
  const label = codeBlockLanguages[language as CodeBlockLanguage];
  return { value: codeBlockLanguageOptions.find(([, other]) => other === label)![0], label };
}
