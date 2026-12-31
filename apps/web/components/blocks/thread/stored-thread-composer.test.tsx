/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { StoredThreadComposer, toThreadDraft } from "./stored-thread-composer";

// New file: the automation page mocks this component, and thread-composer.test.tsx renders the composer without it.
const composerProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("@/components/blocks/thread/thread-composer", () => ({
  ThreadComposer: (props: Record<string, unknown>) => {
    composerProps.current = props;
    return null;
  },
}));
vi.mock("@/components/blocks/agents/agent-automation-fields", () => ({ WorkspacePreferenceSelector: () => null }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useOptionalCurrentOrgProject: () => null }));
vi.mock("@/lib/threads/hooks/use-composer-runtime-overrides", () => ({ useComposerRuntimeOverrides: () => ({}) }));

const profiles = [{ _id: "profile_1", paths: [{ id: "path_1", kind: "repo" }] }] as never;
const value = { ...toThreadDraft(null), profileId: "profile_1", pathId: "path_1", workspace: "worktree" as const };

const composer = (extra: { worktreeOnly?: boolean; value?: typeof value; seedKey?: number } = {}) => (
    <StoredThreadComposer
      seedKey={0}
      projectId={"project_1" as Id<"projects">}
      profiles={profiles}
      value={value}
      onChange={() => {}}
      projectAgents={[]}
      projectAgentId={undefined}
      onProjectAgentChange={() => {}}
      placeholder="Prompt"
      {...extra}
    />
);

function renderComposer(extra: Parameters<typeof composer>[0] = {}) {
  render(composer(extra));
  return composerProps.current!;
}

describe("StoredThreadComposer", () => {
  afterEach(cleanup);

  test("a repository path offers the workspace picker", () => {
    const props = renderComposer();
    expect(props.workspaceSelector).not.toBeNull();
    expect(props.readOnlyWorkspace).toBeUndefined();
  });

  // The summary would read the repository path as Work locally (docs/specs/automations.md#generate-a-pr-guide).
  test("worktree only shows a fixed Worktree in place of the picker", () => {
    const props = renderComposer({ worktreeOnly: true });
    expect(props.workspaceSelector).toBeNull();
    expect(props.readOnlyWorkspace).toEqual({ kind: "worktree" });
  });

  // OS-3446. Closest: the two above, which never rerender. The composer keeps the focus only if this one stays mounted.
  test("the editor's content follows the host's prompt only when the seed key changes", () => {
    const { rerender } = render(composer({ value: { ...value, text: "typed" } }));
    const content = () => JSON.stringify(composerProps.current?.initialComposerContent);
    rerender(composer({ value: { ...value, text: "typed more" } }));
    expect(content()).not.toContain("typed more");
    rerender(composer({ value: { ...value, text: "Agent prompt" }, seedKey: 1 }));
    expect(content()).toContain("Agent prompt");
    expect(composerProps.current?.seedKey).toBe(1);
  });
});
