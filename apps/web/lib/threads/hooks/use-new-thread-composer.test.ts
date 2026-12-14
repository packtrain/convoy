/**
 * @vitest-environment jsdom
 */
import { describe, expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { mergeThreadDraft, type ThreadComposerDraft, type ThreadDraftPatch } from "@/lib/threads/draft-storage";
import type { RememberedNewThreadCliModels } from "@/lib/threads/remembered-new-thread-cli-models";
import type { CliTypeSlug } from "@/lib/threads/types";
import { useNewThreadComposer } from "./use-new-thread-composer";

function draft(overrides: Partial<ThreadComposerDraft>): ThreadComposerDraft {
  return { text: "", updatedAt: 1, ...overrides };
}

function renderComposer(current: ThreadComposerDraft | undefined) {
  return renderHook(
    (props: { draft: ThreadComposerDraft | undefined }) =>
      useNewThreadComposer({
        profiles: [],
        draft: props.draft,
        setDraft: vi.fn(),
        fallbackCliType: "claude-code",
      }),
    { initialProps: { draft: current } }
  );
}

describe("useNewThreadComposer", () => {
  // OS-1716: the artifact-comments handoff can seed this draft while the
  // composer is mounted, and the tiptap editor only reads its content on mount
  // — so the seed count has to move the scope key callers remount on.
  test("the composer seed key tracks the draft's seed count", () => {
    const { result, rerender } = renderComposer(draft({}));
    const initialKey = result.current.composerSeedKey;

    rerender({ draft: draft({ text: "Seeded", seedCount: 1 }) });
    expect(result.current.composerSeedKey).not.toBe(initialKey);

    // Same count, other fields changed: no remount.
    const seededKey = result.current.composerSeedKey;
    rerender({ draft: draft({ text: "Seeded edited", seedCount: 1 }) });
    expect(result.current.composerSeedKey).toBe(seededKey);
  });

  // The task sidebar's composer kept the model it first rendered with, whatever was sent since.
  test("an untouched composer follows the last-used model; a pick holds its runtime", () => {
    const profiles = [{
      _id: "profile_1",
      isOnline: true,
      availableClis: [{ type: "claude-code" as const, version: "2.1.0" }, { type: "codex" as const, version: "0.156.1" }],
      paths: [{ id: "path_1" }],
    }];
    let stored: ThreadComposerDraft | undefined;
    const setDraft = (patch: ThreadDraftPatch) => { stored = mergeThreadDraft(stored, patch); };
    type Props = { remembered: RememberedNewThreadCliModels; rememberedCliType: CliTypeSlug };
    const { result, rerender } = renderHook(
      ({ remembered, rememberedCliType }: Props) =>
        useNewThreadComposer({ profiles, draft: stored, setDraft, fallbackCliType: "claude-code", rememberedCliModels: remembered, rememberedCliType }),
      { initialProps: { remembered: { codex: "gpt-6.3-astra" }, rememberedCliType: "codex" } as Props }
    );
    rerender({ remembered: { codex: "gpt-6.3-astra" }, rememberedCliType: "codex" });
    expect(result.current.resolvedDraftState.cliModel).toBe("gpt-6.3-astra");

    // A message sent elsewhere with Opus 5.5.
    rerender({ remembered: { codex: "gpt-6.3-astra", "claude-code": "opus-5-5" }, rememberedCliType: "claude-code" });
    expect(result.current.resolvedDraftState).toMatchObject({ cliType: "claude-code", cliModel: "opus-5-5" });

    // Picking a model inside the shown runtime keeps that runtime when the last-used one moves on.
    act(() => result.current.handleCliModelChange("sonnet-5-5"));
    rerender({ remembered: { codex: "gpt-6.3-astra", "claude-code": "opus-5-5" }, rememberedCliType: "claude-code" });
    rerender({ remembered: { codex: "gpt-6.3-astra", "claude-code": "opus-5-5" }, rememberedCliType: "codex" });
    expect(result.current.resolvedDraftState).toMatchObject({ cliType: "claude-code", cliModel: "sonnet-5-5" });
  });
});
