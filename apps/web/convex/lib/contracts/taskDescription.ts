import type { JSONContent } from "@tiptap/core";
import { is } from "@/lib/type-guards";
import {
  parseTaskDescriptionMarkdown,
  serializeTaskDescriptionDocAsMarkdown,
} from "@/lib/tasks/task-description-markdown";

type ProseMirrorDocJson = {
  type: "doc";
  content?: JSONContent[];
};

function isProseMirrorDocJson(value: unknown): value is ProseMirrorDocJson {
  if (!is.record(value) || value.type !== "doc") {
    return false;
  }
  if (value.content === undefined) {
    return true;
  }
  return Array.isArray(value.content);
}

function parseStoredDoc(value: string): ProseMirrorDocJson | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isProseMirrorDocJson(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createPlainTextTaskDescriptionDoc(text: string) {
  return {
    type: "doc" as const,
    content: [
      text.length > 0
        ? {
            type: "paragraph" as const,
            content: [{ type: "text" as const, text }],
          }
        : { type: "paragraph" as const },
    ],
  };
}

function normalizeTaskDescriptionString(value: string): string {
  if (parseStoredDoc(value)) {
    return value;
  }

  try {
    return JSON.stringify(parseTaskDescriptionMarkdown(value));
  } catch (error) {
    console.warn("[tasks] Failed to parse markdown task description; falling back to plain-text doc.", error);
    return JSON.stringify(createPlainTextTaskDescriptionDoc(value));
  }
}

/** Turns a written description (doc JSON, or Markdown from an agent) into stored doc JSON. */
export function normalizeTaskDescription(value: string): string;
export function normalizeTaskDescription(value: string | undefined): string | undefined;
export function normalizeTaskDescription(value: string | null): string | null;
export function normalizeTaskDescription(value: string | null | undefined): string | null | undefined;
export function normalizeTaskDescription(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }

  return normalizeTaskDescriptionString(value);
}

/** A stored description as the Markdown agents read. Legacy plain text passes through. */
export function taskDescriptionToMarkdown(value: string): string {
  const doc = parseStoredDoc(value);
  if (!doc) return value;
  try {
    return serializeTaskDescriptionDocAsMarkdown(doc);
  } catch (error) {
    console.warn("[tasks] Failed to serialize task description as markdown; returning stored JSON.", error);
    return value;
  }
}
