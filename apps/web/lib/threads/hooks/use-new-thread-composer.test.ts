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

  // New case: the test above never has a stored runtime the machine lacks.
  test("a pick while the draft's runtime isn't offered belongs to the runtime shown; without one the draft is kept (OS-3362)", () => {
    const profile = (id: string, ...types: CliTypeSlug[]) => ({ _id: id, isOnline: true, availableClis: types.map((type) => ({ type, version: "1.0.0" })), paths: [{ id: `${id}_path` }] });
    const profiles = [profile("team", "claude-code", "codex"), profile("laptop", "claude-code", "github-copilot")];
    const start = (): ThreadComposerDraft => draft({ cliType: "github-copilot", cliModel: "gpt-6-sol", profileId: "team", pathId: "team_path", attachments: { pending: false } });
    const open = () => {
      let stored = start();
      const setDraft = (patch: ThreadDraftPatch) => { stored = mergeThreadDraft(stored, patch); };
      const view = renderHook(() => useNewThreadComposer({ profiles, draft: stored, setDraft, fallbackCliType: "claude-code" }));
      return { pick: (picks: (composer: ReturnType<typeof useNewThreadComposer>) => void) => { act(() => picks(view.result.current)); view.rerender(); return view.result.current.resolvedDraftState; } };
    };

    expect(open().pick((composer) => composer.handleCliModelChange("sonnet-5-5"))).toMatchObject({ cliType: "claude-code", cliModel: "sonnet-5-5" });
    expect(open().pick((composer) => composer.handleModeChange("plan"))).toMatchObject({ cliType: "claude-code", mode: "plan" });
    // A favorite sets the runtime, model and effort in one click.
    expect(open().pick((composer) => { composer.handleCliModelChange("sonnet-5-5"); composer.handleCliEffortChange("high"); }))
      .toMatchObject({ cliType: "claude-code", cliModel: "sonnet-5-5", cliEffort: "high" });
    expect(open().pick((composer) => { composer.handleCliTypeChange("codex"); composer.handleCliModelChange("gpt-6-luna"); composer.handleCliEffortChange("high"); }))
      .toMatchObject({ cliType: "codex", cliModel: "gpt-6-luna", cliEffort: "high" });
    expect(open().pick((composer) => composer.handleWorkingDirectoryChange("laptop", "laptop_path"))).toMatchObject({ cliType: "github-copilot", cliModel: "gpt-6-sol" });
  });

  // New case: no test above has a machine whose repositories arrive after its folder, or a team machine.
  describe("a folder nobody picked (OS-3393)", () => {
    const repo = (id: string) => ({ id, kind: "repo" as const, parentPathId: "acme", gitRemoteUrl: `https://github.com/acme/${id}.git` });
    const machine = (scope: "user" | "team", ...repos: string[]) => ({ _id: "box", isOnline: true, environment: { scope }, paths: [{ id: "acme" }, ...repos.map(repo)] });
    const other = { _id: "other", isOnline: true, paths: [{ id: "notes" }] };
    const open = (profiles: Parameters<typeof useNewThreadComposer>[0]["profiles"], start?: ThreadComposerDraft) => {
      let stored = start;
      const setDraft = (patch: ThreadDraftPatch) => { stored = mergeThreadDraft(stored, patch); };
      const view = renderHook((props: { profiles: typeof profiles }) => useNewThreadComposer({ profiles: props.profiles, draft: stored, setDraft, fallbackCliType: "claude-code" }), { initialProps: { profiles } });
      const show = (next = profiles) => { view.rerender({ profiles: next }); view.rerender({ profiles: next }); return view.result.current.resolvedDraftState; };
      return { view, show, stored: () => stored };
    };

    test("follows a new machine's repositories, which arrive after its folder, then is kept", () => {
      const { show, stored } = open([machine("user"), other]);
      expect(show()).toMatchObject({ profileId: "box", pathId: "acme" });
      expect(stored()).toMatchObject({ profileId: "box", pathId: undefined });
      // Still on this machine, though another is now first.
      expect(show([other, machine("user", "api")])).toMatchObject({ profileId: "box", pathId: "api" });
      expect(stored()?.pathId).toBe("api");
      expect(show([machine("user", "api", "web")]).pathId).toBe("api");
    });

    test("is left open on a team machine with several repositories, until one is picked", () => {
      const { view, show, stored } = open([machine("team", "api", "web")]);
      expect(show()).toMatchObject({ profileId: "box", pathId: "" });
      expect(stored()?.pathId).toBeUndefined();
      act(() => view.result.current.handleWorkingDirectoryChange("box", "web"));
      expect(show().pathId).toBe("web");
    });

    test.each(["user", "team"] as const)("a %s draft that already points at the folder keeps it", (scope) => {
      const { show, stored } = open([machine(scope, "api")], draft({ profileId: "box", pathId: "acme", attachments: { pending: false } }));
      expect(show().pathId).toBe("acme");
      expect(stored()?.pathId).toBe("acme");
    });

    test("a link to a bare folder is a pick, so it is kept", () => {
      let stored: ThreadComposerDraft | undefined;
      const setDraft = (patch: ThreadDraftPatch) => { stored = mergeThreadDraft(stored, patch); };
      renderHook(() => useNewThreadComposer({ profiles: [machine("user"), other], draft: stored, setDraft, fallbackCliType: "claude-code", preselection: { profileId: "other", pathId: "notes" } }));
      expect(stored).toMatchObject({ profileId: "other", pathId: "notes" });
    });
  });
});
