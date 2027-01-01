/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { href, type RouteTarget } from "@/lib/navigation";
import { CurrentOrgProjectProvider } from "@/lib/routing/current-org-project-context";
import { ThreadAgentSelector } from "./thread-agent-selector";

const pushMock = vi.hoisted(() => vi.fn<(target: RouteTarget) => void>());
vi.mock("@/lib/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/navigation")>()),
  useNavigation: () => ({ push: pushMock }),
}));
vi.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: unknown) => (args === "skip" ? undefined : [{ _id: "project_1", alias: "WEB" }, { _id: "project_2", alias: "API" }]),
}));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => false, isDesktopViewport: () => true }));

// cmdk measures and scrolls its list; jsdom has neither API.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};

const AGENTS = [
  { _id: "agent-2", name: "Reviewer", appearance: { color: "#22c55e" } },
  { _id: "agent-1", name: "Implementer", appearance: { color: "#3b82f6" } },
];

function setup(props: Partial<ComponentProps<typeof ThreadAgentSelector>> = {}) {
  const onChange = vi.fn();
  const view = render(<ThreadAgentSelector agents={AGENTS} value={undefined} onChange={onChange} {...props} />);
  return { ...view, onChange };
}
const open = () => fireEvent.keyDown(screen.getByRole("button", { name: /^Agent: / }), { key: "Enter" });
const rows = () => screen.queryAllByRole("option").map((row) => row.querySelector("span.truncate")?.textContent);
const search = (text: string) => fireEvent.change(screen.getByPlaceholderText("Search agents..."), { target: { value: text } });

describe("ThreadAgentSelector", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("renders nothing when the project has no active agents", () => {
    expect(setup({ agents: [] }).container.innerHTML).toBe("");
  });

  test("a stored agent that no longer exists stays clearable: Unknown agent trigger, No agent clears", () => {
    const { onChange } = setup({ agents: [], value: "agent-gone" });
    expect(screen.getByTitle("Unknown agent").textContent).toBe("Unknown agent");
    open();
    const row = screen.getByRole("option", { name: "No agent" });
    // No agent is not check-marked while an id (even a stale one) is stored.
    expect(row.getAttribute("data-checked")).not.toBe("true");
    fireEvent.click(row);
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  test("lists No agent, then the project's agents by name, and opens on the selected one", () => {
    setup({ value: "agent-2" });
    open();
    expect(rows()).toEqual(["No agent", "Implementer", "Reviewer"]);
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Reviewer");
    expect(screen.getByRole("option", { selected: true }).getAttribute("data-checked")).toBe("true");
  });

  test("search narrows the agents by name, says when none match, and starts empty on the next open", () => {
    const { onChange } = setup();
    open();
    search("IMPL");
    expect(rows()).toEqual(["Implementer"]);
    search("zzz");
    expect(rows()).toEqual([]);
    expect(screen.getByText("Nothing found.")).toBeDefined();
    search("impl");
    fireEvent.keyDown(screen.getByPlaceholderText("Search agents..."), { key: "Enter" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("agent-1");
    expect(rows()).toEqual([]);
    open();
    expect(rows()).toHaveLength(3);
  });

  test("the trigger shows only its icon while no agent is picked; a picked agent shows its name", () => {
    setup();
    const trigger = screen.getByTitle("No agent");
    expect(trigger.textContent).toBe("");
    expect(trigger.getAttribute("aria-label")).toBe("Agent: No agent");
    cleanup();
    setup({ value: "agent-2" });
    expect(screen.getByTitle("Reviewer").querySelector("span.truncate")?.className).toContain("@md/composer-bar:inline");
  });

  // Closest: "New workflow…" in workflow-selector.test, whose route comes in as props.
  test("New agent… opens the editor of the composer's project, and is left out where no project page exists", () => {
    const route = { organizationId: "org_1" as Id<"organizations">, organizationSlug: "acme", projectAlias: "API" };
    render(
      <CurrentOrgProjectProvider {...route}>
        <ThreadAgentSelector projectId={"project_1" as Id<"projects">} agents={AGENTS} value={undefined} onChange={vi.fn()} />
      </CurrentOrgProjectProvider>
    );
    open();
    fireEvent.click(screen.getByRole("button", { name: "New agent…" }));
    expect(href(pushMock.mock.lastCall![0])).toBe("/o/acme/WEB/settings/agents/new");
    expect(rows()).toEqual([]);
    cleanup();

    setup({ projectId: "project_1" as Id<"projects"> });
    open();
    expect(screen.queryByRole("button", { name: "New agent…" })).toBeNull();
  });

  // Assignment automation (OS-1138 Phase 4): the pill shows the bound agent
  // normally but can't be changed — like the locked attached task.
  test("locked shows the bound agent without the muted disabled styling and never opens", () => {
    setup({ value: "agent-2", locked: true });
    const trigger = screen.getByTitle("Reviewer");
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.classList.contains("cursor-default")).toBe(true);
    expect(trigger.classList.contains("text-muted-foreground/80")).toBe(false);
    open();
    expect(rows()).toEqual([]);
  });

  test("disabled never opens; pointer cursor only while enabled", () => {
    setup();
    expect(screen.getByTitle("No agent").classList.contains("cursor-pointer")).toBe(true);
    cleanup();
    setup({ disabled: true });
    expect(screen.getByTitle("No agent").classList.contains("cursor-default")).toBe(true);
    open();
    expect(rows()).toEqual([]);
  });
});
