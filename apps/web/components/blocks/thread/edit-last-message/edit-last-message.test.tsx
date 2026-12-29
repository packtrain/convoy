/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { EditLastMessage } from "./edit-last-message";

const composerMock = vi.fn();
let isMobile = false;

const urlsMock = vi.fn(async (): Promise<unknown[]> => []);
vi.mock("convex/react", () => ({ useQuery: () => undefined, useMutation: () => vi.fn(async () => null), useConvex: () => ({ query: urlsMock }) }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => isMobile }));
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

  // Closest: the quotes test below, which reads the same document from a message without files.
  test("opens a sent file's #name as a pill of a composer attachment with its preview URL", async () => {
    const fileName = "CleanShot 2026-12-29 at 22.54.58.png";
    urlsMock.mockResolvedValueOnce([{ storageId: "shot", url: "https://files.test/shot" }]);
    render(
      <EditLastMessage
        {...props}
        initialText={`it stuck: #"${fileName}". Only #missing.png`}
        message={{ ...props.message, attachments: [{ storageId: "shot" as Id<"_storage">, fileName, fileSize: 1, contentType: "image/png", uploadedAt: 1 }] }}
      />
    );
    await waitFor(() => expect(composerMock).toHaveBeenCalled());

    const composer = composerMock.mock.lastCall?.[0];
    expect(composer.initialAttachments).toEqual([{ id: "shot", type: "file", filename: fileName, mediaType: "image/png", url: "https://files.test/shot" }]);
    expect(composer.pendingAttachments).toEqual([expect.objectContaining({ filePartId: "shot", status: "uploaded" })]);
    expect(composer.initialComposerContent.content).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "it stuck: " },
          { type: "fileMention", attrs: { kind: "attachment", attachmentId: "shot", path: fileName } },
          { type: "text", text: ". Only #missing.png" },
        ],
      },
    ]);
  });

  // Closest: the test above; an annotated image's crops are no composer file, so its name needs the image's own pill.
  test("opens an annotated image's original #name as that image's pill, once for all its crops", async () => {
    const annotation = { group: "g", original: { storageId: "shot" as Id<"_storage">, fileName: "shot.png", width: 10, height: 100 }, crop: { y0: 0, y1: 50 }, marks: [] };
    const crop = (id: string) => ({ storageId: id as Id<"_storage">, fileName: "shot-annotated.png", fileSize: 1, contentType: "image/png", uploadedAt: 1, annotation });
    render(<EditLastMessage {...props} initialText="#shot.png" message={{ ...props.message, attachments: [crop("c1"), crop("c2")] }} />);
    await waitFor(() => expect(composerMock).toHaveBeenCalled());
    expect(composerMock.mock.lastCall?.[0].initialComposerContent.content).toEqual([
      { type: "paragraph", content: [{ type: "fileMention", attrs: { kind: "attachment", attachmentId: "g", path: "shot.png" } }] },
    ]);
  });

  test("opens without previews when the URL read fails", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => undefined);
    urlsMock.mockRejectedValueOnce(new Error("offline"));
    render(<EditLastMessage {...props} message={{ ...props.message, attachments: [{ storageId: "shot" as Id<"_storage">, fileName: "a.png", fileSize: 1, contentType: "image/png", uploadedAt: 1 }] }} />);
    await waitFor(() => expect(composerMock.mock.lastCall?.[0].initialAttachments).toEqual([expect.objectContaining({ id: "shot", url: "" })]));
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
