/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { EditLastMessage } from "./edit-last-message";

const composerMock = vi.fn();
let isMobile = false;

vi.mock("convex/react", () => ({ useQuery: () => undefined, useConvex: () => ({}) }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => isMobile }));
const sendBlockMock = vi.fn<(count: number, profile: unknown) => string | null>(() => null);
vi.mock("@/lib/threads/hooks/use-thread-message-attachment-upload", () => ({
  useThreadMessageAttachmentUpload: () => ({ pendingAttachments: [], imageAnnotations: { pills: [], sendBlock: sendBlockMock }, restoreAnnotatedAttachments: () => [] }),
}));
const providedAnnotations: { current?: { sendBlock: (count: number, profile: unknown) => string | null } } = {};
vi.mock("../image-annotations", () => ({
  ImageAnnotationsProvider: ({ value, children }: { value: typeof providedAnnotations.current; children: unknown }) => {
    providedAnnotations.current = value;
    return children;
  },
}));
vi.mock("../thread-composer", () => ({
  ThreadComposer: (props: unknown) => {
    composerMock(props);
    return null;
  },
}));

type Props = ComponentProps<typeof EditLastMessage>;

const props = {
  message: { cliMode: "act", cliModel: undefined, cliEffort: undefined, attachments: [], task: undefined },
  initialText: "hello",
  context: {
    projectId: "project-1",
    selectorsProps: { profiles: [], profileId: "p", pathId: "x", cliType: "claude-code", mode: "act", cliModel: undefined, onModeChange: vi.fn() },
  },
  onCancel: vi.fn(),
  onSubmit: vi.fn(),
} as unknown as Props;

const compactProp = () => composerMock.mock.lastCall?.[0].selectorsProps.compact;

describe("EditLastMessage", () => {
  afterEach(() => {
    cleanup();
    composerMock.mockReset();
  });

  test("the attachment limit counts the files the edit keeps, not only the composer's (OS-2773)", () => {
    const kept = (storageId: string) => ({ storageId: storageId as Id<"_storage">, fileName: `${storageId}.txt`, fileSize: 1, contentType: "text/plain", uploadedAt: 1 });
    render(<EditLastMessage {...props} message={{ ...props.message, attachments: [kept("a"), kept("b")] }} />);

    providedAnnotations.current?.sendBlock(1, undefined);
    expect(sendBlockMock).toHaveBeenLastCalledWith(3, undefined);
  });

  test("footer selectors are icon-only on mobile (OS-2151)", () => {
    isMobile = true;
    render(<EditLastMessage {...props} />);
    expect(compactProp()).toBe(true);
  });

  test("footer selectors keep their labels on desktop", () => {
    isMobile = false;
    render(<EditLastMessage {...props} />);
    expect(compactProp()).toBe(false);
  });

  test("keeps the message's Attached issue and artifacts as locked pills (docs/specs/github-issues.md#attached-issues, OS-3036)", () => {
    const issue = { owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" };
    const artifacts = [{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }];
    render(<EditLastMessage {...props} message={{ ...props.message, issue, artifacts }} />);
    expect(composerMock.mock.lastCall?.[0]).toMatchObject({
      initialAttachedIssue: issue,
      isAttachedIssueRemovable: false,
      initialAttachedArtifacts: artifacts,
      isAttachedArtifactsRemovable: false,
    });
  });

  // Closest: the Attached issue test above, which reads other composer props from a message without quotes.
  test("opens the message's quotes as quote blocks (docs/specs/thread-selection-quote.md#editing-a-message)", () => {
    const citation = "@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```";
    render(<EditLastMessage {...props} initialText={`> first\n> second\n\nWhy?\n\n${citation}`} />);
    expect(composerMock.mock.lastCall?.[0].initialComposerContent.content).toEqual([
      { type: "quoteBlock", attrs: { text: "first\nsecond" } },
      { type: "paragraph", content: [{ type: "text", text: "Why?" }] },
      { type: "quoteBlock", attrs: { text: citation } },
    ]);
  });
});
