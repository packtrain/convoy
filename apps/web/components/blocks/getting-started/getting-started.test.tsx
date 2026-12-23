/**
 * @vitest-environment jsdom
 */
import type { MouseEvent, ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { HelpMenu } from "@/components/blocks/sidebar/help-menu";
import { GettingStartedCard } from ".";

const upsert = vi.hoisted(() => Object.assign(vi.fn(async () => null), { withOptimisticUpdate: () => upsert }) as ReturnType<typeof vi.fn>);
const results = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("convex/react", () => ({
  useQuery: (query: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : results.current[getFunctionName(query)]),
  useMutation: () => upsert,
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ projectAlias: "WEB" }),
  usePathname: () => "/o/acme/WEB",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// jsdom can't navigate; the click still reaches the row's handler.
vi.mock("next/link", () => ({
  default: ({ children, href, onClick }: { children: ReactNode; href: string; onClick?: (event: MouseEvent) => void }) => (
    <a href={href} onClick={(event) => { onClick?.(event); event.preventDefault(); }}>{children}</a>
  ),
}));
vi.mock("@/components/ui/sidebar", () => ({
  SidebarMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarMenuItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarMenuButton: ({ children, tooltip, size, ...props }: { children: ReactNode; tooltip?: string; size?: string }) => <button title={tooltip} data-size={size} {...props}>{children}</button>,
  useSidebar: () => ({ isMobile: false }),
}));
vi.mock("@/components/blocks/user/settings", () => ({
  UserSettingsDialog: ({ open, section }: { open: boolean; section: string }) => (open ? <div>User settings: {section}</div> : null),
}));

const preferences = getFunctionName(api.users.preferences.get);
const projects = getFunctionName(api.projects.core.listByOrganization);
const profiles = getFunctionName(api.cli.profiles.listByProject);

beforeEach(() => {
  results.current = {
    [preferences]: { gettingStartedDismissedAt: null },
    [getFunctionName(api.users.core.current)]: { _id: "me" },
    [projects]: [{ _id: "p1", organizationId: "org_1", alias: "WEB", name: "Website", myRole: "project-admin", createdBy: "me", isArchived: false }],
    [profiles]: [],
    [getFunctionName(api.integrations.github.core.get)]: { configured: true, canManage: true, connections: [] },
    [getFunctionName(api.integrations.github.accounts.listMine)]: { configured: true, organizations: [] },
  };
});
afterEach(() => {
  cleanup();
  upsert.mockClear();
});

const ids = { organizationId: "org_1" as Id<"organizations">, organizationSlug: "acme" };
const card = () => screen.queryByRole("button", { name: /^Getting started/ });
const popup = () => screen.queryByRole("dialog", { name: "Getting started" });

async function openFromHelp(item: string) {
  fireEvent.pointerDown(screen.getByRole("button", { name: /Help & resources/ }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

test("the popup opens from the card, and closing it leaves the card", async () => {
  render(<GettingStartedCard {...ids} />);
  fireEvent.click(card()!);
  expect(popup()).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await vi.waitFor(() => expect(popup()).toBeNull());
  expect(card()).not.toBeNull();
  expect(upsert).not.toHaveBeenCalled();
});

// The card test closes the guide directly. Each walkthrough has its own playback and focus cycle.
test.each([
  ["Task sections", "sections", /grouped by status/],
  ["Board view", "board", /back in List view/],
  ["Recurring tasks", "repeat", /Make recurring/],
])("%s shows the result, replays and returns focus to Organize", async (title, topic, result) => {
  render(<GettingStartedCard {...ids} />);
  fireEvent.click(card()!);
  fireEvent.click(screen.getByRole("button", { name: "Organize" }));
  const row = screen.getByRole("button", { name: new RegExp(title) });
  fireEvent.click(row);
  const dialog = screen.getByRole("dialog", { name: title });
  const video = dialog.querySelector("video");
  expect(video?.getAttribute("src")).toBe(`/walkthroughs/${topic}-light.mp4`);
  if (!video) throw new Error("Missing walkthrough recording");
  Object.defineProperty(video, "duration", { value: 30 });
  fireEvent.loadedMetadata(video);
  const play = vi.spyOn(video, "play").mockResolvedValue();
  const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
  fireEvent.play(video);
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  expect(pause).toHaveBeenCalled();
  fireEvent.pause(video);
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  if (topic === "sections") {
    fireEvent.click(screen.getByRole("button", { name: /Step 3/ }));
    expect(video.currentTime).toBeGreaterThan(5.3);
    expect(screen.getByText(/Type the section name/)).toBeTruthy();
  }
  if (topic === "board") {
    fireEvent.click(screen.getByRole("button", { name: /Step .*Rows by/ }));
    expect(screen.getByText(/Rows by/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Step .*swap/i })).toBeTruthy();
  }
  if (topic === "repeat") {
    fireEvent.click(screen.getByRole("button", { name: /Step .*Start a thread for every occurrence/ }));
    expect(screen.getByText(/Start a thread for every occurrence/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Step .*working directory/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Step .*Codex.*GPT-6\.3 Astra/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Step .*prompt/i })).toBeTruthy();
  }
  expect(video.autoplay).toBe(false);
  const next = screen.getByRole("button", { name: "Next step" });
  for (let i = 0; i < 10 && !next.hasAttribute("disabled"); i++) fireEvent.click(next);
  expect(video.currentTime).toBeGreaterThan(0);
  expect(screen.getByText(result)).toBeTruthy();
  const position = video.currentTime;
  expect(position).toBeLessThan(video.duration);
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(play).toHaveBeenCalledOnce();
  expect(video.currentTime).toBe(position);
  fireEvent.play(video);
  video.currentTime = video.duration;
  fireEvent.timeUpdate(video);
  fireEvent.ended(video);
  fireEvent.click(screen.getByRole("button", { name: "Replay" }));
  expect(video.currentTime).toBe(0);
  expect(play).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Previous step" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await vi.waitFor(() => expect(document.activeElement).toBe(row));
  expect(upsert).not.toHaveBeenCalled();
});

test("the X stores the dismissal on the account without opening the popup", () => {
  render(<GettingStartedCard {...ids} />);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss Getting started" }));
  expect(upsert).toHaveBeenCalledExactlyOnceWith({ gettingStartedDismissedAt: expect.any(Number) });
  expect(popup()).toBeNull();
});

test.each([
  ["while preferences load", () => { results.current[preferences] = undefined; }],
  ["once dismissed", () => { results.current[preferences] = { gettingStartedDismissedAt: 1 }; }],
  ["for someone who created no project here", () => { results.current[getFunctionName(api.users.core.current)] = { _id: "someone else" }; }],
])("the card is hidden %s", (_name, arrange) => {
  arrange();
  render(<GettingStartedCard {...ids} />);
  expect(card()).toBeNull();
});

test("choosing an action closes the popup and links to its page", async () => {
  render(<GettingStartedCard {...ids} />);
  fireEvent.click(card()!);
  const invite = screen.getByRole("link", { name: /Invite teammates/ });
  expect(invite.getAttribute("href")).toBe("/o/acme/WEB/settings/members");
  fireEvent.click(invite);
  await vi.waitFor(() => expect(popup()).toBeNull());
});

test("another machine is added in User settings, Environments", async () => {
  results.current[profiles] = [{ _id: "profile_1" }];
  render(<GettingStartedCard {...ids} />);
  fireEvent.click(card()!);
  fireEvent.click(screen.getByRole("button", { name: /Add another machine/ }));
  await vi.waitFor(() => expect(popup()).toBeNull());
  expect(screen.getByText("User settings: environments")).toBeTruthy();
});

test("the setup rows are a skeleton until the current setup is known", () => {
  results.current[profiles] = undefined;
  render(<GettingStartedCard {...ids} />);
  fireEvent.click(card()!);
  expect(screen.getAllByLabelText("Loading setup actions")).toHaveLength(3);
  expect(screen.queryByRole("link", { name: /Connect your machine/ })).toBeNull();
});

test("Help reopens the popup after a dismissal without bringing the card back, and returns focus", async () => {
  results.current[preferences] = { gettingStartedDismissedAt: 1 };
  render(<><GettingStartedCard {...ids} /><HelpMenu {...ids} /></>);
  await openFromHelp("Getting started");
  await vi.waitFor(() => expect(popup()).not.toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await vi.waitFor(() => expect(popup()).toBeNull());
  expect(card()).toBeNull();
  expect(upsert).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toContain("Help & resources");
});

test("Help opens the shortcuts, and offers Getting started only with a project", async () => {
  results.current[projects] = [];
  render(<HelpMenu {...ids} />);
  await openFromHelp("Keyboard shortcuts");
  await vi.waitFor(() => expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.pointerDown(await screen.findByRole("button", { name: /Help & resources/ }), { button: 0, ctrlKey: false });
  await screen.findByRole("menuitem", { name: "Documentation" });
  expect(screen.queryByRole("menuitem", { name: "Getting started" })).toBeNull();
});
