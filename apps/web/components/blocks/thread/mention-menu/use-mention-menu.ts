"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { JSONContent } from "@tiptap/react";
import { buildMentionMenu, mentionToken, type MentionCategory, type MentionMenuModel, type MentionRow, type MentionSources } from "./categories";

const MENU_KEYS = new Set(["Backspace", "ArrowDown", "ArrowUp", "Enter", "Tab"]);

export const menuLabel = ({ trigger }: MentionMenuModel) => (trigger === "@@" ? "Thread settings" : "Mentions");

/** A row's element ID. Encoded: a key can hold a path, and an ID reference ends at a space. */
export const mentionRowId = (listId: string, row: MentionRow) => `${listId}-${encodeURIComponent(row.key)}`;

/** What a screen reader hears after a search; the editor keeps the focus, so the rows alone say nothing. */
function announcement(menu: MentionMenuModel): string {
  const count = menu.sections.reduce((total, section) => total + section.rows.length, 0);
  if (count > 0) return `${count} ${count === 1 ? "result" : "results"}`;
  return menu.sections.map(({ label, note }) => `${label ?? menuLabel(menu)}: ${note?.text}`).join(". ");
}

/**
 * The menu's rows and the highlighted one: the user's choice while it shows, else the first result, else the first
 * category. `@@` without a query has no best result: only a current value, so Enter changes nothing, or -1.
 */
function highlight(menu: MentionMenuModel, choice: string | null) {
  const rows = menu.sections.flatMap((section) => section.rows);
  const chosen = rows.findIndex((row) => row.key === choice);
  const moved = chosen !== -1;
  const index = moved
    ? chosen
    : menu.trigger === "@@" && menu.query === ""
      ? rows.findIndex((row) => row.current)
      : Math.max(0, rows.findIndex((row) => row.pick.type !== "category"));
  // Until the user moves, Tab takes the suggested category and Enter the result.
  const suggested = moved ? undefined : rows.find((row) => row.pick.type === "category");
  return { rows, index, moved, suggested };
}

/**
 * The `@` menu's state and keys. `text` is the token after `@`, null while there is none; the editor owns the token,
 * so filters and prefixes are the same edit (docs/specs/cli-composer-file-mentions.md#filters-os-3439).
 */
export function useMentionMenu({
  text,
  listId,
  sources,
  onInsert,
  onReplaceToken,
  onRemoveToken,
}: {
  text: string | null;
  /** The list's element ID, which its rows' IDs start with. */
  listId: string;
  sources: MentionSources;
  /** Replace the token with a pill and a space. */
  onInsert: (node: JSONContent) => void;
  /** Rewrite the token, keeping the menu open. */
  onReplaceToken: (token: string) => void;
  /** Delete the token, leaving the rest of the draft and the focus. */
  onRemoveToken: () => void;
}) {
  /** The row the user moved to with the arrow keys, until the token changes. */
  const [choice, setChoice] = useState<string | null>(null);
  const choiceRef = useRef<string | null>(null);
  // The editor's key handler outlives a render, so it reads the latest sources here.
  const sourcesRef = useRef(sources);
  useLayoutEffect(() => {
    sourcesRef.current = sources;
  });

  const choose = (next: string | null) => {
    choiceRef.current = next;
    setChoice(next);
  };

  const pick = ({ pick: action }: MentionRow) => {
    if (action.type === "category") {
      onReplaceToken(action.token);
      return;
    }
    if (action.type === "set") {
      // The host renders the draft without the token first: its handlers then see an empty draft, which takes an agent's prompt.
      flushSync(onRemoveToken);
      if (sourcesRef.current.settings) action.set(sourcesRef.current.settings);
      return;
    }
    const node = action.node();
    if (node) onInsert(node);
  };

  /** Whether the menu for `current` took the key. `current` is the token now, which can be newer than `text`. */
  const handleKeyDown = (event: KeyboardEvent, current: string): boolean => {
    if (!MENU_KEYS.has(event.key)) return false;
    const menu = buildMentionMenu(sourcesRef.current, current);
    if (!menu) return false;
    const { rows, index, moved, suggested } = highlight(menu, choiceRef.current);
    const take = () => {
      event.preventDefault();
      return true;
    };
    if (event.key === "Backspace" && menu.category && menu.query === "" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      onReplaceToken(mentionToken(menu.trigger, null, ""));
      return take();
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && rows.length > 0) {
      const next = event.key === "ArrowDown" ? index + 1 : Math.max(index, 0) - 1;
      choose(rows[(next + rows.length) % rows.length].key);
      return take();
    }
    if (event.key !== "Enter" && event.key !== "Tab") return false;
    // The composer's mode shortcut (docs/specs/cli-thread-modes.md).
    if (event.key === "Tab" && event.shiftKey) return false;
    if (event.key === "Tab" && suggested) {
      pick(suggested);
      return take();
    }
    // Hold the key rather than send the raw token or take a lower row: no row is highlighted, or a section above the
    // highlighted row is still searching. A highlighted category means no result yet, so then any section counts.
    const row: MentionRow | undefined = rows[index];
    const ahead = row?.pick.type === "category" ? menu.sections : menu.sections.slice(0, menu.sections.findIndex((section) => section.rows.includes(row)));
    if (!row || (!moved && ahead.some((section) => section.rows.length === 0 && section.note?.searching))) {
      // Nothing to pick and nothing coming: Tab moves the focus on.
      if (event.key === "Tab" && !row && !menu.sections.some((section) => section.note?.searching)) return false;
      // A line break still breaks.
      const lineBreak = event.key === "Enter" && (event.shiftKey || window.matchMedia?.("(pointer: coarse)").matches);
      return lineBreak ? false : take();
    }
    pick(row);
    return take();
  };

  const menu = text === null ? null : buildMentionMenu(sources, text);
  const active = menu ? highlight(menu, choice) : null;
  const activeRow = active?.rows[active.index];
  return {
    menu,
    /** The token that has no menu. */
    closedOn: menu ? null : text,
    status: menu ? announcement(menu) : "",
    /** The highlighted row's element. */
    activeId: activeRow ? mentionRowId(listId, activeRow) : null,
    /** The category Tab takes. */
    tabKey: active?.suggested?.key,
    pick,
    /** A second word was for the list it searched; in another one it could find nothing, which closes the menu. */
    setCategory: (category: MentionCategory | null) => {
      const query = menu?.query ?? "";
      onReplaceToken(mentionToken(menu?.trigger ?? "@", category, category === menu?.category ? query : query.split(" ")[0]));
    },
    handleKeyDown,
    /** For a new token, or none. */
    reset: () => choose(null),
  };
}

export type MentionMenuState = ReturnType<typeof useMentionMenu>;
