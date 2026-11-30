/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NoProfilesState } from "./no-profiles-state";

const LOADED_EMPTY = { projectName: "", environments: [] };
const offered = vi.hoisted(() => ({ value: { projectName: "", environments: [] } as unknown }));
vi.mock("convex/react", () => ({
  useQuery: () => offered.value,
  useMutation: () => vi.fn(async () => null),
  useConvex: () => ({ query: vi.fn(async () => ({ profileKey: "os", folder: "~/convoy/os" })) }),
}));

function expandOtherWays() {
  fireEvent.click(screen.getByRole("button", { name: "Other ways to connect" }));
}

describe("NoProfilesState", () => {
  afterEach(() => {
    cleanup();
    offered.value = LOADED_EMPTY;
  });

  test("holds the first step while offered environments load, so an enrolled user never sees connect first (CR #13)", () => {
    offered.value = undefined;
    const { container } = render(<NoProfilesState projectId={"proj_abc123" as never} />);
    expect(container.textContent).not.toContain("npx @useconvoy/cli connect");
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
  });

  test("an enrolled user's environment comes first; connect moves under Other ways to connect", () => {
    offered.value = {
      projectName: "Alpha",
      environments: [{ _id: "env1", name: "devbox", mode: "shared", isOnline: true, request: null }],
    };
    const { container } = render(<NoProfilesState projectId={"proj_abc123" as never} />);

    expect(screen.getByRole("button", { name: "Set up devbox here" })).toBeDefined();
    expect(container.textContent).not.toContain("npx @useconvoy/cli connect");
    expandOtherWays();
    expect(container.textContent).toContain("npx @useconvoy/cli connect");
  });

  test("a pending setup shows its state with Cancel instead of the Set up button", () => {
    offered.value = {
      projectName: "Alpha",
      environments: [{ _id: "env1", name: "devbox", mode: "shared", isOnline: false, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } }],
    };
    render(<NoProfilesState projectId={"proj_abc123" as never} />);

    expect(screen.getByText("Waiting for devbox")).toBeDefined();
    expect(screen.getByRole("button", { name: "Cancel setup on devbox" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Set up devbox here" })).toBeNull();
  });

  test("lists each environment as a row with its presence and one Set up action (UX round 1)", () => {
    offered.value = {
      projectName: "Empty",
      environments: [
        { _id: "env1", name: "devbox", mode: "shared", isOnline: true, request: null },
        { _id: "env2", name: "laptop", mode: "shared", isOnline: false, request: null },
      ],
    };
    render(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);

    expect(screen.getByText("Pick an environment to run threads in Empty.")).toBeDefined();
    expect(screen.getByRole("list", { name: "Environments" }).querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByText("Online")).toBeDefined();
    expect(screen.getByText("Offline")).toBeDefined();
    expect(screen.getByRole("button", { name: "Set up laptop here" }).textContent).toBe("Set up");
  });

  test("Cancel and Discard keep focus on the row's first button as the row changes (UX round 2)", () => {
    const env = { _id: "env1", name: "laptop", mode: "shared", isOnline: true };
    offered.value = { projectName: "Empty", environments: [{ ...env, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } }] };
    const view = render(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);
    const cancel = screen.getByRole("button", { name: "Cancel setup on laptop" });
    cancel.focus();
    fireEvent.click(cancel);
    offered.value = { projectName: "Empty", environments: [{ ...env, request: null }] };
    view.rerender(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set up laptop here" }));

    offered.value = { projectName: "Empty", environments: [{ ...env, request: { _id: "r2", status: "failed", error: "boom", profileKey: "os", folder: "~/convoy/os" } }] };
    view.rerender(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);
    expect(screen.getByRole("button", { name: "Retry setup on laptop" })).toBeDefined();
    const dismiss = screen.getByRole("button", { name: "Discard setup on laptop" });
    dismiss.focus();
    fireEvent.click(dismiss);
    offered.value = { projectName: "Empty", environments: [{ ...env, request: null }] };
    view.rerender(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set up laptop here" }));
  });

  // Closest test, "Cancel and Discard keep focus", toggles a row in place; this one goes through the popup.
  test("after Set up, focus skips the pending row's Cancel, so a second Enter keeps the request (OS-2668 UX round 1)", async () => {
    const env = { _id: "env1", name: "laptop", mode: "isolated", isOnline: true };
    offered.value = { projectName: "Empty", environments: [{ ...env, request: null }] };
    const view = render(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);
    fireEvent.click(screen.getByRole("button", { name: "Set up laptop here" }));
    const submit = await screen.findByRole("button", { name: "Set up" });
    await vi.waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    offered.value = { projectName: "Empty", environments: [{ ...env, request: { _id: "r1", status: "pending", profileKey: "os" } }] };
    await act(async () => { fireEvent.click(submit); });
    view.rerender(<NoProfilesState projectId={"proj_abc123" as never} projectName="Empty" />);
    await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(screen.getByRole("list", { name: "Environments" }));
  });

  test("shows one primary command and collapses the other two", () => {
    const { container } = render(<NoProfilesState projectId={"proj_abc123" as never} />);

    expect(container.textContent).toContain("npx @useconvoy/cli connect");
    expect(container.textContent).not.toContain("npx @useconvoy/cli setup");
    expect(
      screen.getByRole("button", { name: "Other ways to connect" }).getAttribute("aria-expanded")
    ).toBe("false");
    expect(screen.getAllByRole("button", { name: "Copy command" })).toHaveLength(1);
  });

  // Interactive connect asks for the deployment URL, so it is shown before the fold.
  test("shows the backend URL above the fold with its own copy button", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example-123.convex.cloud");
    render(<NoProfilesState projectId={"proj_abc123" as never} />);

    expect(screen.getByText("Backend URL")).toBeDefined();
    expect(screen.getByText("https://example-123.convex.cloud")).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy backend URL" })).toBeDefined();
    vi.unstubAllEnvs();
  });

  test("keeps every copy button visible and wraps long commands in the box", () => {
    const { container } = render(<NoProfilesState projectId={"proj_abc123" as never} />);
    expandOtherWays();

    const copyButtons = screen.getAllByRole("button", { name: "Copy command" });
    expect(copyButtons).toHaveLength(3);
    for (const button of copyButtons) {
      expect(button.className).not.toContain("opacity-0");
    }
    for (const code of container.querySelectorAll("code")) {
      expect(code.className).toContain("whitespace-pre-wrap");
    }
  });

  test("renders quick-start commands with project-prefilled values", () => {
    const { container } = render(
      <NoProfilesState
        projectId={"proj_abc123" as never}
        projectName="Project Alpha"
        projectAlias="ABC"
      />
    );
    expandOtherWays();

    expect(screen.getByText("Create profile")).toBeTruthy();
    expect(screen.queryByText("Fully automatic profile setup")).toBeNull();
    expect(container.textContent).toContain("npx @useconvoy/cli setup --project");
    expect(container.textContent).toContain(
      "--project proj_abc123 --profile 'Project Alpha' --profile-key abc --url"
    );
    expect(container.textContent).not.toContain("--api-key <api_key>");
    expect(container.textContent).not.toContain("--path .");
    expect(
      container.textContent
    ).toContain("npx @useconvoy/cli connect --profile abc");
  });

  test("falls back to placeholders when project values are unavailable", () => {
    const { container } = render(<NoProfilesState />);
    expandOtherWays();

    expect(
      container.textContent
    ).toContain("--project <project_id> --profile default --profile-key default");
  });
});
