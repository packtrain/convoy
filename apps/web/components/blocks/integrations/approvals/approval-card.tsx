"use client";

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useAction, useMutation } from "convex/react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronRight, ShieldQuestion, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { ApprovalCard as Approval } from "@/convex/integrations/lib/validators";
import { wholeAccount } from "@/convex/lib/contracts/integrations";
import { findScroller } from "@/components/blocks/thread/message-parts/components/offscreen-rows";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { AlwaysAllowDialog } from "../connectors/always-allow-dialog";
import { actionTitle, ServiceIcon } from "../connectors/use-connector-tool";

// Everything one approval is bound to, for the person who decides (docs/specs/connectors.md#approvals).

/**
 * Characters that don't show, look like a space or reorder the text around them, and the ⟨ that marks them here. An emoji keeps its color selector.
 * Also every combining character after four in a row: more than writing needs, and enough of them cover the lines around.
 */
const hidden = /(?!(?<=\p{Extended_Pictographic})\uFE0F|[ \n])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u27E8]|(?<=\p{M}{4})\p{M}/gu;
const spaces = (gap: string) => (gap.length === 1 ? "⟨1 space⟩" : `⟨${gap.length} spaces⟩`);
/** Text as it is sent, with nothing in it that a person can't see. */
function visible(text: string) {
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

/** What a request does, in the words of the thread's own rows. One from before its service was kept has the catalog's name for it. */
export function changeTitle({ provider, operation, tool, names }: Pick<Approval, "provider" | "operation"> & { tool: Pick<Approval["tool"], "name">; names: Pick<Approval["names"], "service"> }) {
  return `${visibleName(provider ? actionTitle(operation, provider) : tool.name)} in ${names.service}`;
}

const spelled = new Map([["id", "ID"], ["ids", "IDs"], ["url", "URL"], ["urls", "URLs"]]);
/** The words of a field's name, or none for one that isn't made of plain words. */
const nameWords = (name: string) =>
  /^[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*$/.test(name) ? name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]/) : [];

/** A readable label for each field. A field without one keeps its real name: two fields must never look the same. */
function fieldLabels(names: string[]) {
  const labels = names.map((name) => {
    const label = nameWords(name).map((word) => spelled.get(word) ?? word).join(" ");
    return label.charAt(0).toUpperCase() + label.slice(1);
  });
  const uses = new Map<string, number>();
  for (const text of [...names, ...labels.filter((label, index) => label !== names[index])]) uses.set(text, (uses.get(text) ?? 0) + 1);
  return new Map(names.flatMap((name, index) => (labels[index] && uses.get(labels[index]) === 1 ? [[name, labels[index]] as const] : [])));
}

const mainText = ["title", "subject", "name", "summary", "message", "text", "body", "content", "description", "comment"];
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const idPlace = mainText.length + 1;
/** Where a field goes: the main text first, in the order a person would write it, and plain IDs last. */
function fieldPlace([name, value]: [string, unknown]) {
  const words = nameWords(name);
  const last = words.at(-1) ?? "";
  // "Name" alone: a user name or a file name is a detail.
  const main = typeof value === "string" && (last !== "name" || words.length === 1) ? mainText.indexOf(last) : -1;
  if (main >= 0) return main;
  const id = typeof value === "number" ? last === "id" : typeof value === "string" && /^\S{1,100}$/.test(value) && (last === "id" || uuid.test(value));
  return id ? idPlace : mainText.length;
}

/** Tells text from the number, list or yes/no it reads like. */
function textMark(value: unknown) {
  if (typeof value !== "string") return null;
  if (value.trim() === "") return "Empty";
  try {
    JSON.parse(value);
    return "Text";
  } catch {
    return null;
  }
}

/** Whether a box has more below what shows, unless that is only its 12 px of space at the end. The scrollbar alone doesn't say so everywhere. */
function useMoreBelow() {
  const [more, setMore] = useState(false);
  const measure = (box: HTMLElement) => setMore(box.scrollHeight - box.scrollTop - box.clientHeight > 12);
  const ref = useCallback((box: HTMLElement | null) => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(box));
    observer.observe(box);
    // What's in it grows when the details open.
    observer.observe(box.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return { more, ref, measure };
}

/** False for a moment after `key` changes, so a double click on one request doesn't land on the next one. Null is never settled. */
function useSettled(key: string | null) {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setSettled(key), 1000);
    return () => {
      clearTimeout(timer);
      setSettled(null);
    };
  }, [key]);
  return key !== null && settled === key;
}

/** Whether a deadline passed, also when the computer slept through it. `then` runs when it passes while this is on screen. */
export function usePassed(at: number, then?: () => void) {
  const [before] = useState(() => at <= Date.now());
  const [passed, setPassed] = useState(before);
  const during = passed && !before;
  useEffect(() => {
    const check = () => setPassed(at <= Date.now());
    // The longest a browser's timer can wait.
    const timer = setTimeout(check, Math.min(Math.max(at - Date.now(), 0), 2 ** 31 - 1));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [at]);
  const pass = useEffectEvent(() => then?.());
  useEffect(() => {
    if (during) pass();
  }, [during]);
  return { passed, during };
}

type Entry = Approval["history"]["entries"][number];

const happened: Record<Entry["outcome"], (when: string) => string> = {
  success: (when) => `went through on ${when}`,
  uncertain: (when) => `was sent on ${when}, and may have gone through`,
  provider: (when) => `failed on ${when}, and part of it may have happened`,
  declined: (when) => `was declined on ${when}`,
};
/** Never "today": a card can stay open past midnight, and what a person ticked has to stay the same. */
const day = (at: number) => format(at, "d MMM 'at' h:mm a");
const tell = ({ at, outcome }: Entry) => happened[outcome](day(at));

/** Where each word of an element's text is, and whether it's on screen with nothing over it. */
function wordsOf(element: HTMLElement) {
  const text = element.firstChild!;
  return [...text.textContent!.matchAll(/\S+/g)].map(({ index, 0: word }) => {
    const range = document.createRange();
    range.setStart(text, index);
    range.setEnd(text, index + word.length);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    const shows = [top + 2, bottom - 2].every((y) => element.parentElement!.contains(document.elementFromPoint((left + right) / 2, y)));
    return { index, top, shows };
  });
}

/**
 * What already happened to the same change, in the label of the box that accepts it. A press counts only with the whole label on
 * screen, and brings it there otherwise. A change in the history needs a new one of these (a `key`): a press on the old box ends with it.
 */
function History({ entries, service, checked, disabled, check }: { entries: Entry[]; service: string; checked: boolean; disabled: boolean; check: (checked: boolean) => void }) {
  const statement = useRef<HTMLSpanElement>(null);
  // The words that were on screen, by where they start, for a label that never fits at once.
  const read = useRef<number[]>([]);
  const [refusals, setRefusals] = useState(0);
  const settled = useSettled(String(refusals));
  const runs = entries.filter((entry) => entry.outcome !== "declined");
  const [last] = runs.length > 0 ? runs : entries;
  const happenedBefore = `The same change ${runs.length > 1 ? `may have gone through ${runs.length} times, the last one on ${day(last.at)}` : tell(last)}. Make this change ${runs.length > 0 ? "again" : "anyway"}`;
  function press(on: boolean) {
    if (!on) return check(false);
    if (!settled) return;
    const label = statement.current!;
    const seen = new Set(read.current);
    const look = () => {
      const words = wordsOf(label);
      for (const word of words) if (word.shows) seen.add(word.index);
      return words;
    };
    const words = look();
    if (seen.size === words.length) return check(true);
    // From the start, box included, then on to the part that wasn't on screen yet.
    const next = read.current.length === 0 ? label.parentElement!.getBoundingClientRect() : words.find((word) => !seen.has(word.index))!;
    const scroller = findScroller(label) ?? document.documentElement;
    scroller.scrollTop += next.top - Math.max(0, scroller.getBoundingClientRect().top);
    // When it fits, it has to be there as a whole at the next press.
    read.current = look().every((word) => word.shows) ? [] : [...seen];
    setRefusals(refusals + 1);
  }
  return (
    <>
      <div role="alert" className="mb-2 shrink-0 rounded-md border border-warning/40 bg-warning-soft p-2 text-warning-foreground">
        <label className="flex items-start gap-2 font-medium">
          {/* It stays on after a refused press, or the keyboard would lose it. */}
          <Checkbox checked={checked} disabled={disabled || (!settled && refusals === 0)} onCheckedChange={(on) => press(on === true)} className="border-current" />
          <span ref={statement}>{happenedBefore}</span>
        </label>
        {refusals > 0 && !checked && <p role="status" className="mt-1 pl-6">Read all of this first, then tick the box.</p>}
        {runs.length > 0 && <p className="mt-1 pl-6">Check in {service} first, or it may happen twice.</p>}
      </div>
      {entries.length > 1 && (
        <ul aria-label="What happened before" className="mb-2 shrink-0 list-disc pl-4 text-muted-foreground">
          {entries.map((entry, index) => <li key={index}>It {tell(entry)}</li>)}
        </ul>
      )}
    </>
  );
}

/** Keeps text in its own box. The padding leaves room for letters that are taller than their line. */
const clip = "-my-0.5 min-w-0 overflow-clip py-0.5";

/** How many lines of a long value show at first, and after how many the fade makes them hard to read. The `6lh` and `3lh` below go with these. */
const LINES = 6;
const CLEAR_LINES = 4;

/** A long value cut to its first lines, with a button for the rest. Fewer than three hidden lines aren't worth one. `cut` runs when it's cut again. */
function LongValue({ text, className, labelId, cut }: { text: string; className: string; labelId: string; cut: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState({ lines: 0, marked: false });
  // The inner element keeps its whole height while the outer one is cut.
  const ref = useCallback((inner: HTMLElement | null) => {
    if (!inner) return;
    const measure = () => {
      const line = parseFloat(getComputedStyle(inner).lineHeight);
      // Not on screen, as in a request further down the deck.
      if (!inner.offsetHeight || !line) return;
      const content = inner.textContent!;
      const mark = content.lastIndexOf("⟨");
      let marked = false;
      if (mark >= 0) {
        const range = document.createRange();
        range.setStart(inner.firstChild!, mark);
        range.setEnd(inner.firstChild!, content.indexOf("⟩", mark) + 1);
        marked = range.getBoundingClientRect().bottom - inner.getBoundingClientRect().top > (CLEAR_LINES + 0.5) * line;
      }
      setSize({ lines: Math.round(inner.offsetHeight / line), marked });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  const hiddenLines = size.lines - LINES;
  const long = hiddenLines > 2;
  function toggle() {
    flushSync(() => setOpen(!open));
    if (!open) return;
    cut();
    // The rest is gone from above the pointer. Stay at the value.
    box.current!.scrollIntoView({ block: "nearest" });
  }
  return (
    <div ref={box}>
      {/* Clipped, not hidden: selecting text could scroll a hidden one, and nothing would say that its start is out of view. */}
      <p className={cn(clip, className, long && !open && "max-h-[calc(6lh+0.25rem)] [mask-image:linear-gradient(black_calc(100%-3lh),transparent)]")}>
        <span ref={ref} data-value className="block">{text}</span>
      </p>
      {long && (
        <button type="button" aria-expanded={open} aria-describedby={labelId} onClick={toggle} className="flex items-center gap-1 rounded py-1 text-left text-xs text-muted-foreground hover:text-foreground">
          <ChevronDown className={cn("size-3.5 shrink-0", open && "rotate-180")} />
          {open ? "Show less" : `Show ${hiddenLines} more lines${size.marked ? ", with marked characters" : ""}`}
        </button>
      )}
    </div>
  );
}

/** What the agent set, as a person would read it in the service. Convoy's own marks are in boxes of their own: a name can contain any text. */
function Fields({ input, labels, cut }: { input: [string, unknown][]; labels: Map<string, string>; cut: () => void }) {
  const base = useId();
  return input.map(([name, value], index) => {
    const labelId = `${base}${index}`;
    const text = visible(typeof value === "string" ? value : JSON.stringify(value, null, 2));
    const id = fieldPlace([name, value]) === idPlace;
    const label = labels.get(name);
    const mark = textMark(value);
    return (
      <div key={name} data-field={id ? "id" : "text"} className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", id && "flex flex-wrap gap-x-2 text-[11px] text-muted-foreground")}>
        <p className="min-w-0 overflow-clip text-muted-foreground">
          <span id={labelId} className={cn(!label && "font-mono")}>{label ?? visibleName(name)}</span>
          {mark && <Badge variant="outline" className="ml-1.5 align-middle">{mark}</Badge>}
        </p>
        {id ? <p className={clip}>{text}</p> : <LongValue text={text} className={typeof value === "string" ? "text-sm" : "font-mono"} labelId={labelId} cut={cut} />}
      </div>
    );
  });
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[7rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** What a person rarely needs to decide. */
function Details({ approval, labels }: { approval: Approval; labels: Map<string, string> }) {
  const { names, identity, signIn, tool, operation } = approval;
  const defaults = tool.unset.filter((field) => field.default !== null);
  const empty = tool.unset.filter((field) => field.default === null);
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 rounded py-1 text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 shrink-0 group-data-[state=open]:rotate-90" />
        Details
      </CollapsibleTrigger>
      <CollapsibleContent role="group" aria-label="Details">
        <dl className="mt-1 space-y-1.5 pb-1">
          <Row label="Tool ID">
            <span className="font-mono">{visible(operation)}</span>
            {tool.description && <span className="block text-muted-foreground">{visible(tool.description)}</span>}
          </Row>
          <Row label="Connection">{visibleName(names.connection)}</Row>
          <Row label="Account">
            {identity !== null ? visibleName(identity) : signIn ? `Convoy can’t see whose ${names.service} account this is` : `None, ${names.service} needs no sign-in`}
            {signIn && ` · ${visibleName(names.resource)}`}
          </Row>
          <Row label="Sent through">Composio · {visibleName(names.gateway)}</Row>
          <Row label="Project">{visibleName(names.project)}</Row>
          {labels.size > 0 && (
            <Row label="Field names">
              {[...labels].map(([name, label]) => <span key={name} className="block">{label} <span className="font-mono text-muted-foreground">{name}</span></span>)}
            </Row>
          )}
          {defaults.length > 0 && (
            <Row label="Default values">
              {defaults.map((field) => (
                <span key={field.name} className="flex flex-wrap gap-x-2 font-mono whitespace-pre-wrap">
                  <span className="min-w-0 text-muted-foreground">{visibleName(field.name)}</span>
                  <span className="min-w-0">{visible(field.default!)}</span>
                </span>
              ))}
            </Row>
          )}
          {empty.length > 0 && (
            <Row label="Not set">
              <span className="flex flex-wrap gap-1 font-mono whitespace-pre-wrap">
                {empty.map((field) => <span key={field.name} className="min-w-0 rounded border px-1">{visibleName(field.name)}</span>)}
              </span>
            </Row>
          )}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Whose account changes, and in which project when that isn't clear. The connection's name and the part of the account only where they say more. */
function accountLine({ identity, signIn, showProject, names }: Approval) {
  const connection = visibleName(names.connection);
  return [
    ...(identity === null ? [`Connection: ${connection}`, signIn ? "account unknown" : "no account needed"] : [visibleName(identity)]),
    identity !== null && ![identity, names.service].includes(names.connection) && connection,
    names.resource !== wholeAccount.name && visibleName(names.resource),
    showProject && `Project: ${visibleName(names.project)}`,
  ].filter(Boolean).join(" · ");
}

type ApprovalCardProps = {
  approval: Approval;
  disabled?: boolean;
  /** Whether the thread's deck has more requests. Its line that says so is below the card. */
  several?: boolean;
  className?: string;
  decided?: () => void;
};

export function ApprovalCard({ approval, disabled = false, several = false, className, decided }: ApprovalCardProps) {
  const { approvalId, provider, operation, names, tool, history, offers } = approval;
  const decide = useMutation(api.integrations.approvals.decide);
  const allow = useAction(api.integrations.tools.allow);
  const [allowing, setAllowing] = useState(false);
  const [busy, setBusy] = useState(false);
  // The tick is for one history. It's gone for good when that changes, also if the old one comes back.
  const { revision } = history;
  const [tick, setTick] = useState({ revision, on: false });
  if (tick.revision !== revision) setTick({ revision, on: false });
  const known = history.entries.length === 0 || tick.on;
  const { more, ref, measure } = useMoreBelow();
  const { passed: over } = usePassed(approval.expiresAt, decided);
  const locked = !useSettled(disabled ? null : approvalId) || busy || over;
  // Everything that can move the buttons while the pointer is on one. The next click must not land on another.
  const [cuts, setCuts] = useState(0);
  const still = useSettled([cuts, revision, offers.thread, offers.always, several].join());
  const input = Object.entries(JSON.parse(approval.input) as Record<string, unknown>).sort((one, other) => fieldPlace(one) - fieldPlace(other));
  const labels = fieldLabels([...input.map(([name]) => name), ...tool.unset.map(({ name }) => name)]);
  const off = locked || !still || !known;
  /** `scope` also allows the tool's next changes, in the project before this one is approved. */
  async function answer(approve: boolean, scope?: "thread" | "project") {
    if (approve ? off : locked || !still) return;
    setBusy(true);
    let allowed = false;
    try {
      const { projectId, connectionId, version } = approval;
      if (scope === "project") {
        await allow({ projectId, connectionId, version, changes: true, operations: [operation], permission: "always", destructive: tool.destructive });
        allowed = true;
      }
      await decide({ approvalId, approve, ...(approve ? { revision } : {}), ...(scope === "thread" ? { thread: true } : {}) });
    } catch (error) {
      if (allowed) toast.error(`The tool is now on Always allow, but this change wasn’t approved. ${getMutationErrorMessage(error, "Try Approve once.")}`);
      else showConvexErrorToast(error, "Could not save your decision");
      setBusy(false);
    }
    // Also after a refusal: what the card shows may be out of date.
    decided?.();
  }
  /** The card can change behind the open dialog. */
  function confirmProject() {
    if (!off) return void answer(true, "project");
    const why = over ? "The time to decide is over." : !known ? "What happened before with this change is different now. Read it on the card first." : "The card just changed. Look at it again.";
    toast.error(`Nothing was allowed or approved. ${why}`);
  }
  return (
    <div className={cn("flex min-w-0 flex-col overflow-y-auto rounded-lg border border-border bg-card p-3 text-xs", className)}>
      <div className="mb-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <div className="flex min-w-0 gap-2">
            <span className="flex h-5 shrink-0 items-center">{provider ? <ServiceIcon provider={provider} name={names.service} /> : <ShieldQuestion className="size-4" />}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{changeTitle(approval)}?</span>
          </div>
          {tool.destructive && <Badge variant="destructive">Can delete or overwrite</Badge>}
        </div>
        <p className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{accountLine(approval)}</p>
      </div>
      {history.entries.length > 0 && (
        <History key={revision} entries={history.entries} service={names.service} checked={known} disabled={locked} check={(on) => setTick({ revision, on })} />
      )}
      {/* It scrolls on its own, so the buttons stay in reach. On a screen too short for both, the whole card scrolls too.
          `basis-[content]` with a height: it shrinks to 8 rem, and a shorter change is only as tall as its text. */}
      <div className="relative flex h-32 basis-[content] flex-col">
        {/* `scroll-pb`: what the keyboard reaches isn't left under the notice. */}
        <div ref={ref} onScroll={(event) => measure(event.currentTarget)} role="group" aria-label="The change" className="min-h-0 scroll-pb-16 overflow-y-auto" tabIndex={0}>
          {/* With the 4 px that Details ends with, open or not, 12 px without text (`useMoreBelow`). */}
          <div className="space-y-2 pb-2">
            <div role="group" aria-label="What is sent" className="space-y-2">
              {input.length === 0 && <p className="text-muted-foreground">{tool.unset.some((field) => field.default !== null) ? "The agent set nothing. The service uses its default values, listed in the details." : "Nothing besides the action itself."}</p>}
              <Fields input={input} labels={labels} cut={() => setCuts((count) => count + 1)} />
            </div>
            <Details approval={approval} labels={new Map(input.flatMap(([name]) => (labels.has(name) ? [[name, labels.get(name)!] as const] : [])))} />
          </div>
        </div>
        {/* Over the end of the text, so it takes no space and never moves a button. */}
        {more && <p className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-card from-40% to-transparent pt-10 pb-1.5 text-muted-foreground">There is more below.</p>}
      </div>
      <div className="mt-1 flex shrink-0 flex-wrap items-center gap-2">
        <Button size="sm" variant={tool.destructive ? "destructive" : "default"} disabled={off} onClick={() => void answer(true)}>
          <Check /> Approve once
        </Button>
        {offers.thread && (
          <Button size="sm" variant="outline" disabled={off} onClick={() => void answer(true, "thread")}>
            Allow in this thread
          </Button>
        )}
        {offers.always && (
          <Button size="sm" variant="outline" disabled={off} onClick={() => setAllowing(true)}>
            Always allow in this project
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={locked || !still} onClick={() => void answer(false)}>
          <X /> Decline
        </Button>
        {over && <span className="text-muted-foreground">The time to decide is over.</span>}
        {/* It keeps its place after the tick, or the buttons would move. */}
        {!over && history.entries.length > 0 && <span className={cn("text-muted-foreground", known && "invisible")}>Tick the box at the top first.</span>}
      </div>
      {allowing && (
        <AlwaysAllowDialog
          connection={visibleName(names.connection)}
          tool={{ name: visibleName(tool.name), destructive: tool.destructive }}
          note="This also approves the change on this card."
          confirm={confirmProject}
          cancel={() => setAllowing(false)}
        />
      )}
    </div>
  );
}
