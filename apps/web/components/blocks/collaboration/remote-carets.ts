import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { getVersion } from "prosemirror-collab";

/** Someone else in the doc, as their caret and avatar show them. */
export type PresentPerson = { userId: string; name: string; image?: string; color: string };

// Set on received steps by our prosemirror-sync patch (patches/@convex-dev__prosemirror-sync@0.3.0.patch).
const CLIENT_IDS_META = "convexSyncClientIds";
// Per user: where the caret is, and which edit put it there (a new edit redraws it, so its name shows again).
type Caret = { pos: number; edit: number };
const carets = new PluginKey<Map<string, Caret>>("remoteCarets");

/** The user a `<userId>:<tab>` client ID names; null for agent edits ("transform") and old clients. */
export function clientAuthor(clientId: unknown): string | null {
  if (typeof clientId !== "string") return null;
  const colon = clientId.indexOf(":");
  return colon > 0 ? clientId.slice(0, colon) : null;
}

/**
 * Where each other user's last received step ends in `tr.doc`. Steps at or below `historyVersion` came
 * before this editor opened, so they draw nothing. Mapping uses assoc -1: typing at a caret leaves it put.
 */
function lastEdits(tr: Transaction, fromVersion: number, ownClientId: string, historyVersion: number | null): Map<string, number> {
  const edits = new Map<string, number>();
  const clientIds = tr.getMeta(CLIENT_IDS_META) as unknown[] | undefined;
  if (!clientIds || !tr.docChanged || historyVersion === null) return edits;
  // prosemirror-collab drops our confirmed prefix, then puts the received steps after the inverted local ones.
  let ours = 0;
  while (ours < clientIds.length && clientIds[ours] === ownClientId) ours++;
  const offset = ((tr.getMeta("rebased") as number | undefined) ?? 0) - ours;
  const ownUser = clientAuthor(ownClientId);
  // Newest first, so each author's position is mapped once.
  for (let i = clientIds.length - 1; i >= ours && fromVersion + i + 1 > historyVersion; i--) {
    const user = clientAuthor(clientIds[i]);
    const step = tr.steps[offset + i];
    if (!user || user === ownUser || edits.has(user) || !step) continue;
    let end: number | null = null;
    step.getMap().forEach((_oldStart, _oldEnd, _newStart, newEnd) => (end = newEnd));
    // Mark steps change no positions; their range still says where the person was.
    if (end === null && "to" in step && typeof step.to === "number") end = step.to;
    if (end !== null) edits.set(user, tr.mapping.slice(offset + i + 1).map(end, -1));
  }
  return edits;
}

// The name is CSS-generated (`data-name`), so it stays out of the doc's text: print copies and heading lookups read that.
function caretWidget(person: PresentPerson) {
  const caret = document.createElement("span");
  caret.className = "collaboration-caret";
  caret.dataset.name = person.name;
  caret.style.setProperty("--caret-color", person.color);
  caret.contentEditable = "false";
  return caret;
}

/**
 * Draws a named caret where each person in the doc last typed, from the client IDs on received steps.
 * `setPeople` takes who is present; carets of anyone else stay hidden. See docs/specs/collaborative-documents.md#remote-carets.
 */
export function remoteCarets(ownClientId: string) {
  let people = new Map<string, PresentPerson>();
  let historyVersion: number | null = null;
  let edits = 0;
  const views = new Set<EditorView>();
  const extension = Extension.create({
    name: "remoteCarets",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: carets,
        view(view) {
          views.add(view);
          return { destroy: () => void views.delete(view) };
        },
        state: {
          init: () => new Map<string, Caret>(),
          apply(tr, current, oldState) {
            if (!tr.docChanged) return current;
            const next = new Map<string, Caret>();
            for (const [user, caret] of current) next.set(user, { ...caret, pos: tr.mapping.map(caret.pos, -1) });
            for (const [user, pos] of lastEdits(tr, getVersion(oldState), ownClientId, historyVersion)) next.set(user, { pos, edit: ++edits });
            return next;
          },
        },
        props: {
          decorations(state) {
            const widgets: Decoration[] = [];
            for (const [user, { pos, edit }] of carets.getState(state) ?? []) {
              const person = people.get(user);
              if (!person) continue;
              widgets.push(Decoration.widget(pos, () => caretWidget(person), { key: `${user}:${edit}:${person.name}:${person.color}`, side: -1 }));
            }
            return DecorationSet.create(state.doc, widgets);
          },
        },
      }),
    ],
  });
  const setPeople = (next: PresentPerson[]) => {
    people = new Map(next.map((person) => [person.userId, person]));
    // A no-op transaction redraws the decorations.
    for (const view of views) view.dispatch(view.state.tr.setMeta(carets, true));
  };
  // The server's version when the editor opened; until it is known, every step counts as history.
  const setHistoryVersion = (version: number) => {
    historyVersion ??= version;
  };
  return { extension, setPeople, setHistoryVersion };
}
