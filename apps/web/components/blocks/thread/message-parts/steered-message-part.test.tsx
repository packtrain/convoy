/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { SteeredMessagePart } from "./steered-message-part";

// Attachment pills paint from envelope metadata; signed URLs resolve through a
// lazy query the pill only fires on click (OS-1600). OS-2769: PR chips need the
// connected repositories, and their card reads the PR only once hovered.
const query = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useQuery: query, useConvex: () => ({ query: (ref: unknown, args: unknown) => Promise.resolve(query(ref, args)) }) }));
const route = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useOptionalCurrentOrgProject: () => route.value }));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));

vi.mock("@/components/blocks/thread/response-attachments", () => ({
  ResponseAttachments: ({ messageId, attachments, className }: { messageId: string; attachments: Array<{ fileName: string }>; className?: string }) => (
    <div data-testid="response-attachments" data-message-id={messageId} className={className}>
      {attachments.map((attachment) => attachment.fileName).join(",")}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  query.mockReset();
  route.value = null;
});

const basePart = {
  type: "runtime-notice" as const,
  code: "steered-message",
  title: "Steered",
  message: "steer me",
};

describe("SteeredMessagePart", () => {
  test("renders the steered user message's attachments and artifacts from the lookup (OS-3036)", () => {
    render(
      <SteeredMessagePart
        part={{
          ...basePart,
          message: "steer me #design.png",
          detailsJson: JSON.stringify({ messageId: "user-message-1" }),
        }}
        getSteeredUserMessage={(messageId) =>
          messageId === "user-message-1"
            ? {
                attachments: [
                  {
                    storageId: "storage-1",
                    fileName: "design.png",
                    fileSize: 1234,
                    contentType: "image/png",
                    uploadedAt: 1,
                  },
                ],
                artifacts: [{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }],
              }
            : undefined
        }
      />
    );

    expect(screen.getByRole("button", { name: "Preview design.png" })).toBeDefined();
    const host = screen.getByTestId("response-attachments");
    expect(host.getAttribute("data-message-id")).toBe("user-message-1");
    expect(host.textContent).toBe("design.png");
    expect(host.classList.contains("items-end")).toBe(true);
    expect(screen.getByText("Spec")).toBeDefined();
  });

  // Closest: thread-message-list.test.tsx, "a decision on a change is one line". A decision steered into a run has no row there.
  test("shows a decision's short line, with the full text a click away", () => {
    const change = { decision: "approved", provider: "notion", operation: "NOTION_CREATE_PAGE", tool: "create page", service: "Notion" } as const;
    render(<SteeredMessagePart part={{ ...basePart, detailsJson: '{"messageId":"m1"}' }} getSteeredUserMessage={() => ({ attachments: [], sentBy: { kind: "connectorApproval", change } })} />);

    const line = screen.getByText("Approved: Create page in Notion");
    expect(line.closest("details")?.open).toBe(false);
    expect(line.closest("details")?.textContent).toContain("steer me");
  });

  test("renders text-only for legacy markers without a messageId", () => {
    render(<SteeredMessagePart part={basePart} />);

    expect(screen.getByText("steer me")).toBeDefined();
  });

  test("opens a PR chip's hover card for the thread's project", async () => {
    route.value = { organizationId: "org_1", organizationSlug: "org", projectAlias: "API" };
    query.mockImplementation((ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      if (getFunctionName(ref).endsWith(":listLinkTargets")) return [{ projectAlias: "API", repositoryId: "repo_1", owner: "acme", name: "web" }];
      return { _id: "pr1", repositoryId: "repo_1", number: 12, title: "Fix login redirect", author: "octocat", state: "open", draft: false, providerUpdatedAt: Date.now() };
    });
    render(<SteeredMessagePart part={{ ...basePart, message: "see acme/web#12" }} projectId={"p1" as Id<"projects">} />);

    fireEvent.pointerEnter(screen.getByRole("link").parentElement!);
    expect(await screen.findByText("Fix login redirect")).toBeDefined();
    expect(query).toHaveBeenCalledWith(expect.anything(), { projectId: "p1", owner: "acme", name: "web", number: 12 });
  });
});
