import type { AutomationToolList } from "@/convex/integrations/lib/validators";
import type { AutomationChange } from "@/convex/lib/contracts/automations";
import type { DecidedChange } from "@/convex/lib/contracts/validators";

// How a change that an agent asked for reads to a person (docs/specs/connectors.md#approvals). A service writes these names, so they are untrusted.

/** A tool's ID in plain words, without the service it's for. */
export function actionTitle(operation: string, provider: string) {
  const [words, service] = [operation, provider].map((id) => id.toLowerCase().split(/[._-]+/));
  // Catalog names can repeat the service after the verb, e.g. LINEAR_LIST_LINEAR_ISSUES.
  for (const at of [0, 1]) if (service.every((word, index) => words[at + index] === word)) words.splice(at, service.length);
  const label = words.join(" ").trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Run connector";
}

/**
 * Characters that don't show, look like a space or reorder the text around them, and the ⟨ that marks them here. An emoji keeps its color selector.
 * Also every combining character after four in a row: more than writing needs, and enough of them cover the lines around.
 */
const hidden = /(?!(?<=\p{Extended_Pictographic})\uFE0F|[ \n])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u27E8]|(?<=\p{M}{4})\p{M}/gu;
const spaces = (gap: string) => (gap.length === 1 ? "⟨1 space⟩" : `⟨${gap.length} spaces⟩`);
/** Text as it is sent, with nothing in it that a person can't see. */
export function visible(text: string) {
  return text
    .replace(hidden, (char) => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`)
    // Every gap once, then a look at what follows: `/ +$/` takes seconds for a long one.
    .replace(/ +/g, (gap, at: number, all: string) => ("\n".includes(all.charAt(at + gap.length)) ? spaces(gap) : gap))
    .replace(/\n{4,}/g, (gap) => `⟨${gap.length - 1} empty lines⟩`)
    .replace(/\n$/, "\n⟨empty line⟩");
}

/** A name on one line. A browser draws several spaces as one, and two accounts can differ only in that. */
export function visibleName(name: string) {
  return visible(name).replace(/ {2,}/g, spaces).replaceAll("\n", "⟨new line⟩");
}

/** What a change does, in the words of the thread's own rows. One from before its service was kept has the catalog's name for it. */
export function changeTitle({ provider, operation, tool, names }: { provider?: string | null; operation: string; tool: { name: string }; names: { service: string } }) {
  return `${visibleName(provider ? actionTitle(operation, provider) : tool.name)} in ${visibleName(names.service)}`;
}

const decided = {
  approved: "Approved",
  thread: "Approved, and allowed in this thread",
  automation: "Approved, and allowed for this automation",
  always: "Approved, and always allowed in this workspace",
  declined: "Declined",
  withdrawn: "Approval taken back",
} satisfies Record<DecidedChange["decision"], string>;

/** What a person sees of the message that tells an agent their decision. Null for any other message, and for one from before `change` was kept. */
export function decisionLine(sentBy: { kind: string; change?: DecidedChange } | undefined) {
  if (!sentBy?.change) return null;
  const { decision, tool, service, ...change } = sentBy.change;
  return `${decided[decision]}: ${changeTitle({ ...change, tool: { name: tool }, names: { service } })}`;
}

const edited: Record<AutomationChange["kind"], (name?: string) => string> = {
  automation: () => "this automation",
  agent: (name) => `the agent ${name}`,
  prompt: (name) => `the prompt /${name}`,
  skill: (name) => `the skill ${name}`,
};

/** "Sam edited the agent Triage", for what paused an automation's list. Names three edits. */
export function editsText(edits: NonNullable<AutomationToolList["paused"]>) {
  const all = new Intl.ListFormat("en");
  const people = Map.groupBy(edits.slice(0, 3), ({ by }) => by);
  const who = all.format([...people].map(([by, own]) => `${by} edited ${all.format(own.map(({ kind, name }) => edited[kind](name)))}`));
  return `${who}${edits.length > 3 ? ", among other edits" : ""}`;
}
