/**
 * @vitest-environment jsdom
 */
// Closest existing case: message-queue.test.tsx's badge labels. It renders queue rows
// once and has no transcript cache, so it cannot show a remount reading again.
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { TranscriptReadCacheProvider } from "@/components/blocks/thread/transcript-read-cache-context";
import { AutomatedSenderBadge } from "./message-sent-by-badge";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

const useQueryMock = vi.fn();
const oneShotMock = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useConvex: () => ({ query: (...args: unknown[]) => oneShotMock(...args) }),
}));

describe("AutomatedSenderBadge", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("a name read still in flight when the badge unmounts serves the remount (OS-3176)", async () => {
    let resolve: (name: string) => void = () => {};
    oneShotMock.mockReturnValue(new Promise((done) => (resolve = done)));
    const sentBy = { kind: "automation" as const, automationId: "auto_1" as Id<"automations"> };
    const badge = (key: string) => (
      <TranscriptReadCacheProvider>
        <AutomatedSenderBadge key={key} sentBy={sentBy} />
      </TranscriptReadCacheProvider>
    );
    const { rerender } = render(badge("first"));
    rerender(<TranscriptReadCacheProvider><div /></TranscriptReadCacheProvider>);
    await act(async () => resolve("Review PRs"));

    rerender(badge("again"));

    expect(await screen.findByText("Review PRs")).toBeTruthy();
    expect(oneShotMock).toHaveBeenCalledTimes(1);
    expect(useQueryMock.mock.calls.every(([, args]) => args === "skip")).toBe(true);
  });

  test("outside a thread view the badge stays subscribed", () => {
    useQueryMock.mockImplementation((_ref: unknown, args: unknown) => (args === "skip" ? undefined : "Review PRs"));
    render(<AutomatedSenderBadge sentBy={{ kind: "automation", automationId: "auto_1" as Id<"automations"> }} />);

    expect(screen.getByText("Review PRs")).toBeTruthy();
    expect(oneShotMock).not.toHaveBeenCalled();
  });

  // Closest: the test above, which has no page to link to.
  test("an automation's name links to its page, and a deleted one has no link", () => {
    useQueryMock.mockReturnValue("Review PRs");
    const badge = <AutomatedSenderBadge sentBy={{ kind: "automation", automationId: "auto_1" as Id<"automations"> }} organizationSlug="acme" projectAlias="SUP" />;
    const { rerender } = render(badge);
    expect(screen.getByRole("link", { name: "Review PRs" }).getAttribute("href")).toBe("/o/acme/SUP/settings/automations/auto_1");

    useQueryMock.mockReturnValue(null);
    rerender(<div />);
    rerender(badge);
    expect(screen.getByText("Automation")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
