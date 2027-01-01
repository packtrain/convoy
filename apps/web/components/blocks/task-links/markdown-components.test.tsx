/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MessageResponse } from "@/components/ai-elements/message";
import { getAppUrlBase } from "@/convex/lib/shared/appUrl";
import { appRoute, href } from "@/lib/navigation";
import { TaskLinkHandlersContext } from ".";

const push = vi.fn();
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ organizationSlug: "acme", projectAlias: "OS" }),
  usePathname: () => "/o/acme/OS/threads",
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  push.mockReset();
});

const app = `${getAppUrlBase()}/o/acme/OS`;
const MARKDOWN = `I filed [Workspace default views](${app}?task=OS-2148 "type=feature; status=To Do").

- [Add board rows](${app}?task=OS-2138 "type=feature; status=Done")
- [Add sections](${app}?task=OS-2137 "type=feature; status=In Review")

[Kanban card flickers](${app}?task=OS-2141 "type=bug; status=Blocked")

See the [Implementation plan](${app}?task=OS-2148&artifact=kd71plan "type=md").

- [Implementation plan](${app}?task=OS-2148&artifact=kd71plan "type=md")
- [Mockup](${app}?task=OS-2148&artifact=kd72mock "type=html")

No snapshot: [Board cleanup](${app}?task=OS-2099). Bare: ${app}?task=OS-2100

Other project: [Elsewhere](${getAppUrlBase()}/o/acme/WEB?task=WEB-1 "status=Done").`;

function renderMessage(markdown = MARKDOWN) {
  const handlers = { onOpenTask: vi.fn(), onOpenArtifact: vi.fn(), onOpenPullRequest: vi.fn((repo: string) => repo === "contoso/convoy") };
  render(
    <TaskLinkHandlersContext.Provider value={handlers}>
      <MessageResponse>{markdown}</MessageResponse>
    </TaskLinkHandlersContext.Provider>
  );
  return handlers;
}

const texts = (elements: HTMLElement[]) => elements.map((element) => element.textContent);

describe("task links in messages", () => {
  test("renders lists as tables, lone links as blocks, and in-sentence links as chips", async () => {
    renderMessage();
    const [taskTable, artifactTable] = await screen.findAllByTestId("task-link-table");

    expect(texts(within(taskTable).getAllByTestId("task-link-block"))).toEqual([
      "OS-2138Add board rowsDone",
      "OS-2137Add sectionsIn Review",
    ]);
    expect(screen.getAllByTestId("task-link-block").at(-1)?.textContent).toBe("OS-2141Kanban card flickersBlocked");
    expect(texts(within(artifactTable).getAllByTestId("artifact-link-block"))).toEqual([
      "Implementation planmdOS-2148",
      "MockuphtmlOS-2148",
    ]);
    expect(screen.getByTestId("artifact-link-chip").textContent).toBe("Implementation planmd");
    expect(texts(screen.getAllByTestId("task-link-chip"))).toEqual([
      "OS-2148Workspace default viewsTo Do",
      "OS-2099Board cleanup",
      "OS-2100",
      "WEB-1ElsewhereDone",
    ]);
    expect(screen.queryByRole("button", { name: /Workspace default views/ })).toBeNull();
  });

  test("keeps a mixed list as bullets with chips", async () => {
    renderMessage(`- [Clean up fixtures](${app}?task=OS-1001 "type=chore; status=Done")
- [Investigate](${app}?task=OS-1002 "type=investigation; status=To Do") was created in To Do`);
    const chips = await screen.findAllByTestId("task-link-chip");

    expect(texts(chips)).toEqual(["OS-1001Clean up fixturesDone", "OS-1002InvestigateTo Do"]);
    expect(screen.queryByTestId("task-link-block")).toBeNull();
    expect(screen.queryByTestId("task-link-table")).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => item.className.includes("list-none"))).toEqual([false, false]);
  });

  test("keeps names with inline markdown as plain text (OS-2269)", async () => {
    renderMessage(`- [Bare \`convoy\` prompts](${app}?task=OS-2266 "type=bug; status=To Do")
- [A **bold** _title_](${app}?task=OS-2270 "type=bug; status=To Do")

Chip: [\`convoy tasks\` fails](${app}?task=OS-2267 "type=bug; status=To Do") and [The \`audit\` notes](${app}?task=OS-2256&artifact=kd73audit "type=md").`);
    const rows = await screen.findAllByTestId("task-link-block");

    expect(texts(rows)).toEqual(["OS-2266Bare `convoy` promptsTo Do", "OS-2270A bold titleTo Do"]);
    expect(screen.getByTestId("task-link-chip").textContent).toBe("OS-2267`convoy tasks` failsTo Do");
    expect(screen.getByTestId("artifact-link-chip").textContent).toBe("The `audit` notesmd");
  });

  test("opens tasks and artifacts of the current project in place", async () => {
    const path = href(appRoute.projectArtifact("acme", "OS", "kd73guide"));
    const { onOpenTask, onOpenArtifact } = renderMessage(`${MARKDOWN}

[Project guide](${getAppUrlBase()}${path})`);
    const [taskTable, artifactTable] = await screen.findAllByTestId("task-link-table");

    const row = within(taskTable).getAllByTestId("task-link-block")[0];
    expect(row.getAttribute("href")).toBe("/o/acme/OS?task=OS-2138");
    fireEvent.click(row);
    fireEvent.click(within(artifactTable).getAllByTestId("artifact-link-block")[1]);

    expect(onOpenTask).toHaveBeenCalledWith("OS-2138");
    expect(onOpenArtifact).toHaveBeenCalledWith("kd72mock");
    const guide = screen.getByText("Project guide");
    fireEvent.click(guide);
    expect(onOpenArtifact).toHaveBeenLastCalledWith("kd73guide");
    expect(guide.closest("a")?.getAttribute("href")).toBe(path);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  test("renders PR links as blocks, tables, and chips that open the PR reader", async () => {
    const pr = (number: number) => `${app}/pull-requests?repo=contoso/convoy&pr=${number}`;
    renderMessage(`I opened [Add PR previews](${pr(8)} "state=open") for review.

[Fix login redirect](${pr(9)} "state=merged")

- [Draft the guide](${pr(10)} "state=draft")
- [Old approach](${pr(11)} "state=closed")

No snapshot: [Bare title](${pr(12)}).`);
    const table = await screen.findByTestId("task-link-table");

    expect(texts(within(table).getAllByTestId("pull-request-link-block"))).toEqual(["#10Draft the guideDraft", "#11Old approachClosed"]);
    expect(screen.getAllByTestId("pull-request-link-block")[0].textContent).toBe("#9Fix login redirectMerged");
    expect(texts(screen.getAllByTestId("pull-request-link-chip"))).toEqual(["Open#8Add PR previews", "#12Bare title"]);
    expect(screen.queryByRole("button", { name: /Add PR previews/ })).toBeNull();

  });

  test("opens a PR of the current project in place, and navigates when the host can't show it (OS-3398)", async () => {
    const pr = (alias: string, repo: string) => `${getAppUrlBase()}/o/acme/${alias}/pull-requests?repo=${repo}&pr=8`;
    const { onOpenPullRequest } = renderMessage(
      `Here: [One](${pr("OS", "contoso/convoy")}), [Two](${pr("OS", "contoso/other")}), [Three](${pr("WEB", "contoso/convoy")}).`
    );
    const [here, unconnected, otherProject] = await screen.findAllByTestId("pull-request-link-chip");

    fireEvent.click(here);
    expect(onOpenPullRequest).toHaveBeenCalledExactlyOnceWith("contoso/convoy", 8);
    fireEvent.click(here, { metaKey: true });
    expect(onOpenPullRequest).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();

    fireEvent.click(unconnected);
    expect(push).toHaveBeenLastCalledWith("/o/acme/OS/pull-requests?repo=contoso%2Fother&pr=8", expect.anything());
    fireEvent.click(otherProject);
    expect(push).toHaveBeenLastCalledWith("/o/acme/WEB/pull-requests?repo=contoso%2Fconvoy&pr=8", expect.anything());
    expect(onOpenPullRequest).toHaveBeenCalledTimes(2);
  });

  test("handles malformed escapes and keeps the warning for external artifact URLs", async () => {
    const path = href(appRoute.projectArtifact("acme", "OS", "kd73"));
    renderMessage(`See [bad task](/o/%E0%A4/OS?task=OS-1), [odd PR](/o/%E0%A4/OS/pull-requests?repo=a/b&pr=8) and [external](https://example.org${path}).`);

    expect((await screen.findByRole("button", { name: "bad task" })).textContent).toBe("bad task");
    expect(screen.getByTestId("pull-request-link-chip").textContent).toBe("#8odd PR");
    fireEvent.click(screen.getByRole("button", { name: "external" }));
    expect(screen.getByRole("dialog", { name: "Open external link?" })).toBeTruthy();
  });

  test("navigates in the app to another project or a specific artifact comment", async () => {
    const other = href(appRoute.projectArtifact("acme", "WEB", "kd74"));
    const comment = href(appRoute.projectArtifact("acme", "OS", "kd73", "comment1"));
    const { onOpenTask, onOpenArtifact } = renderMessage(`${MARKDOWN}

See [Guide](${other}) and [Feedback](${comment}).`);
    fireEvent.click(await screen.findByText("Elsewhere"));

    expect(onOpenTask).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/o/acme/WEB?task=WEB-1", expect.anything());
    fireEvent.click(screen.getByText("Guide"));
    expect(push).toHaveBeenLastCalledWith(other, expect.anything());
    fireEvent.click(screen.getByText("Feedback"));
    expect(push).toHaveBeenLastCalledWith(comment, expect.anything());
    expect(onOpenArtifact).not.toHaveBeenCalled();
  });
});
