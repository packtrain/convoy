/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "@/convex/_generated/api";
import { buildSetupThreadPrompt, SETUP_GOAL_EXAMPLE } from "@/lib/onboarding/first-thread";
import { OnboardingWizard } from "./onboarding-wizard";

const state = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  replace: vi.fn(),
  toastError: vi.fn(),
  wide: false,
}));

vi.mock("convex/react", () => ({
  useQuery: (query: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : state.queries.get(getFunctionName(query))),
  useMutation: (mutation: FunctionReference<"mutation">) => {
    const name = getFunctionName(mutation);
    if (!state.mutations.has(name)) state.mutations.set(name, vi.fn().mockResolvedValue(null));
    return state.mutations.get(name);
  },
}));
vi.mock("@/lib/auth/use-app-auth-readiness", () => ({ useAppAuthReadiness: () => ({ status: "authenticated", userId: "u1" }) }));
vi.mock("@/hooks/browser/use-media-query", () => ({ useMediaQuery: () => state.wide }));
vi.mock("@/components/blocks/user/settings/user-settings-dialog", () => ({ UserSettingsDialog: () => null }));
vi.mock("@/lib/toast", () => ({ toast: { error: state.toastError, success: vi.fn() } }));
// The real composer is a TipTap editor; this stand-in keeps its contract: seeded by seedKey, saved content before text, reports both, submits.
vi.mock("@/components/blocks/thread/thread-composer", () => ({
  ThreadComposer: (props: {
    seedKey: string;
    initialInput?: string;
    initialComposerContent?: { text?: string };
    onInputChange: (text: string) => void;
    onComposerContentChange: (content: object) => void;
    onSubmit: (message: { text: string; files: [] }) => Promise<void>;
    selectorsProps: { cliType: string; onPathChange: (profileId: string, pathId: string) => void };
  }) => {
    const seeded = props.initialComposerContent?.text ?? props.initialInput;
    let text = seeded ?? "";
    return (
      <div key={props.seedKey}>
        <textarea
          aria-label="Follow-up message"
          defaultValue={seeded}
          onChange={(event) => {
            text = event.target.value;
            props.onInputChange(text);
            props.onComposerContentChange({ type: "doc", text });
          }}
        />
        <span>Composer agent: {props.selectorsProps.cliType}</span>
        <button type="button" onClick={() => props.selectorsProps.onPathChange("prof2", "repo")}>
          Use Laptop
        </button>
        <button type="button" onClick={() => void props.onSubmit({ text, files: [] })}>
          Send message
        </button>
      </div>
    );
  },
}));
vi.mock("@/components/blocks/thread/thread-mini-preview", () => ({ ThreadMiniPreview: () => <div>Setup thread</div> }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/onboarding",
  useRouter: () => ({ replace: state.replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const mutation = (ref: FunctionReference<"mutation">) => {
  const name = getFunctionName(ref);
  if (!state.mutations.has(name)) state.mutations.set(name, vi.fn().mockResolvedValue(null));
  return state.mutations.get(name)!;
};
const setup = {
  organization: { _id: "org1", name: "Ada's Organization", slug: "ada-xyz" },
  project: { _id: "proj1", name: "My First Workspace", alias: "MFW" },
};
const onlineProfile = {
  _id: "prof1",
  name: "Local Dev",
  paths: [{ id: "repo", path: "/home/ada/app", label: "app" }],
  createdAt: 0,
  isOnline: true,
  availableClis: [{ type: "codex", version: "1" }],
};

function continueButton() {
  return screen.getByRole("button", { name: /^(Continue|Create tasks)/ });
}

// Spec: docs/specs/onboarding.md
describe("OnboardingWizard", () => {
  beforeEach(() => {
    state.queries.clear();
    state.mutations.clear();
    state.replace.mockReset();
    state.toastError.mockReset();
    state.wide = false;
    localStorage.clear();
    state.queries.set(getFunctionName(api.users.core.getSetup), setup);
    state.queries.set(getFunctionName(api.cli.profiles.listByProject), []);
    state.queries.set(getFunctionName(api.cli.profiles.listRuntimeCatalogs), []);
  });
  afterEach(cleanup);

  test("saves only the edited names on Continue, suggests the prefix, and keeps drafts on Back", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    const { container } = render(<OnboardingWizard />);
    random.mockRestore();
    const header = () => container.querySelector('[data-scene="Forest"]');
    expect(header()).not.toBeNull();
    expect(header()?.querySelector("#horizon")).toBeNull();
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "Orbit Mobile" } });
    expect(screen.getByLabelText<HTMLInputElement>("Prefix").value).toBe("OM");

    fireEvent.click(continueButton());

    await screen.findByRole("heading", { name: "Connect your machine" });
    expect(header()?.querySelector("#horizon")).toBeTruthy();
    expect(mutation(api.projects.core.updateAlias)).toHaveBeenCalledWith({ id: "proj1", alias: "OM" });
    expect(mutation(api.projects.core.update)).toHaveBeenCalledWith({ id: "proj1", name: "Orbit Mobile" });
    expect(mutation(api.organizations.core.update)).not.toHaveBeenCalled();
    expect(screen.getAllByText("Waiting for your machine…").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Check your terminal/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connection help" }));
    expect(await screen.findByText(/Check your terminal/)).toBeDefined();
    expect(continueButton()).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace name").value).toBe("Orbit Mobile");
    expect(header()).not.toBeNull();
    expect(header()?.querySelector("#horizon")).toBeNull();
  });

  test("shows a refused save inline and stays on the first step", async () => {
    mutation(api.projects.core.updateAlias).mockRejectedValue(new Error("Project alias already in use"));
    render(<OnboardingWizard />);
    fireEvent.change(screen.getByLabelText("Prefix"), { target: { value: "ab" } });

    fireEvent.click(continueButton());

    expect((await screen.findByRole("alert")).textContent).toBe("Project alias already in use");
    expect(screen.getByRole("heading", { name: "Welcome to Convoy" })).toBeDefined();
  });

  test("skip ends setup and opens the project without starting a thread", async () => {
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    await screen.findByRole("heading", { name: "Connect your machine" });

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));

    await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/o/ada-xyz/MFW", { scroll: false }));
    expect(mutation(api.users.core.finishSetup)).toHaveBeenCalledTimes(1);
    expect(mutation(api.cli.threads.core.create)).not.toHaveBeenCalled();
  });

  test("starts the goal's thread on the confirmed folder, follows it, and waits for the user to open the project", async () => {
    state.queries.set(getFunctionName(api.cli.profiles.listByProject), [onlineProfile]);
    mutation(api.cli.threads.core.create).mockResolvedValue("thread1");
    const view = render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    await screen.findByText("Connected: Local Dev");
    expect(screen.queryByText("/home/ada/app")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connected folder" }));
    expect(await screen.findByText("/home/ada/app")).toBeDefined();
    fireEvent.click(continueButton());
    await screen.findByRole("heading", { name: "What are you building?" });

    expect(screen.getByRole<HTMLInputElement>("radio", { name: /Codex/ }).checked).toBe(true);
    expect(continueButton()).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Use example" }));
    await act(async () => {
      fireEvent.click(continueButton());
    });

    expect(mutation(api.cli.threads.core.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: "prof1",
        pathId: "repo",
        cliType: "codex",
        content: buildSetupThreadPrompt({ projectId: "proj1", projectName: "My First Workspace", goal: SETUP_GOAL_EXAMPLE }),
      })
    );
    expect(mutation(api.users.core.linkSetupThread)).toHaveBeenCalledWith({ threadId: "thread1" });

    // The linked thread survives a refresh: the wizard follows it until the run settles.
    state.queries.set(getFunctionName(api.users.core.getSetup), { ...setup, threadId: "thread1" });
    state.queries.set(getFunctionName(api.cli.threads.core.getStreamMetadata), {});
    state.queries.set(getFunctionName(api.cli.threads.core.get), { _id: "thread1", status: "streaming" });
    view.rerender(<OnboardingWizard />);
    expect(screen.getByRole("heading", { name: "Your agent is planning" })).toBeDefined();
    expect(mutation(api.users.core.finishSetup)).not.toHaveBeenCalled();

    state.queries.set(getFunctionName(api.cli.threads.core.get), { _id: "thread1", status: "failed" });
    view.rerender(<OnboardingWizard />);
    expect(screen.getByText(/The run failed/)).toBeDefined();
    expect(mutation(api.users.core.finishSetup)).not.toHaveBeenCalled();

    // waiting_input is the agent asking the user something, not a finished run.
    state.queries.set(getFunctionName(api.cli.threads.core.get), { _id: "thread1", status: "waiting_input" });
    view.rerender(<OnboardingWizard />);
    expect(mutation(api.users.core.finishSetup)).not.toHaveBeenCalled();

    // A completed run waits for the user to open the project.
    state.queries.set(getFunctionName(api.cli.threads.core.get), { _id: "thread1", status: "completed" });
    view.rerender(<OnboardingWizard />);
    expect(screen.getByRole("heading", { name: "Your tasks are ready" })).toBeDefined();
    expect(mutation(api.users.core.finishSetup)).not.toHaveBeenCalled();
    expect(state.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Open workspace now/ }));
    await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/o/ada-xyz/MFW", { scroll: false }));
    expect(mutation(api.users.core.finishSetup)).toHaveBeenCalledTimes(1);
  });

  test("sends the message as edited in the preview composer, locking the goal while the edit has text", async () => {
    state.wide = true;
    state.queries.set(getFunctionName(api.cli.profiles.listByProject), [onlineProfile]);
    mutation(api.cli.threads.core.create).mockResolvedValue("thread1");
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    await screen.findByText("Connected: Local Dev");
    fireEvent.click(continueButton());
    let composer = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Follow-up message" });
    expect(composer.value).toContain(SETUP_GOAL_EXAMPLE);

    fireEvent.change(composer, { target: { value: "Plan three tasks." } });
    expect(screen.getByLabelText("Workspace goal")).toHaveProperty("disabled", true);
    fireEvent.change(composer, { target: { value: "" } });
    expect(screen.getByLabelText("Workspace goal")).toHaveProperty("disabled", false);
    composer = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Follow-up message" });
    await waitFor(() => expect(composer.value).toContain(SETUP_GOAL_EXAMPLE));
    fireEvent.change(composer, { target: { value: "Plan three tasks." } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    });

    expect(mutation(api.cli.threads.core.create)).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "prof1", pathId: "repo", cliType: "codex", content: "Plan three tasks." })
    );
    expect(mutation(api.users.core.linkSetupThread)).toHaveBeenCalledWith({ threadId: "thread1" });
  });

  // New case: every folder in the tests around it is a plain one.
  test("a sole folder with one repository starts the thread in it (OS-3393)", async () => {
    const paths = [{ id: "acme", path: "/acme", label: "acme" }, { id: "api", path: "/acme/api", label: "api", kind: "repo", parentPathId: "acme" }];
    state.queries.set(getFunctionName(api.cli.profiles.listByProject), [{ ...onlineProfile, paths }]);
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    await screen.findByText("Connected: Local Dev");
    fireEvent.click(continueButton());
    fireEvent.click(await screen.findByRole("button", { name: "Use example" }));
    await act(async () => { fireEvent.click(continueButton()); });
    expect(mutation(api.cli.threads.core.create)).toHaveBeenCalledWith(expect.objectContaining({ profileId: "prof1", pathId: "api" }));
  });

  test("keeps the agent picker and the composer's agent and folder in sync", async () => {
    state.wide = true;
    const laptop = { ...onlineProfile, _id: "prof2", name: "Laptop", paths: [{ id: "repo", path: "/home/ada/other", label: "other" }] };
    const both = { ...onlineProfile, availableClis: [{ type: "codex", version: "1" }, { type: "claude-code", version: "1" }] };
    state.queries.set(getFunctionName(api.cli.profiles.listByProject), [both, laptop]);
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    fireEvent.click(await screen.findByRole("radio", { name: /Local Dev/ }));
    fireEvent.click(continueButton());
    await screen.findByText("Coding agents on Local Dev");
    expect(screen.queryByText("/home/ada/app")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Agent folder" }));
    expect(await screen.findByText("/home/ada/app")).toBeDefined();

    fireEvent.click(screen.getByRole("radio", { name: /Claude Code/ }));
    expect(screen.getByText("Composer agent: claude-code")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Use Laptop" }));
    expect(await screen.findByText("Coding agents on Laptop")).toBeDefined();
  });

  test("keeps a sole folder after a second machine connects", async () => {
    const profilesKey = getFunctionName(api.cli.profiles.listByProject);
    state.queries.set(profilesKey, [onlineProfile]);
    const view = render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    await screen.findByText("Connected: Local Dev");
    fireEvent.click(continueButton());
    await screen.findByRole("heading", { name: "What are you building?" });

    state.queries.set(profilesKey, [onlineProfile, { ...onlineProfile, _id: "prof2", name: "Laptop" }]);
    view.rerender(<OnboardingWizard />);

    expect(screen.getByText("Coding agents on Local Dev")).toBeDefined();
  });

  test("locks the names while Continue saves them", async () => {
    mutation(api.projects.core.updateAlias).mockReturnValue(new Promise(() => {}));
    render(<OnboardingWizard />);
    fireEvent.change(screen.getByLabelText("Prefix"), { target: { value: "AB" } });

    fireEvent.click(continueButton());

    await waitFor(() => expect(screen.getByLabelText("Workspace name").matches(":disabled")).toBe(true));
    expect(screen.getByLabelText("Organization name").matches(":disabled")).toBe(true);
  });

  test("names an offline profile's key in the reconnect command only when it is a valid key", async () => {
    const profilesKey = getFunctionName(api.cli.profiles.listByProject);
    state.queries.set(profilesKey, [{ ...onlineProfile, isOnline: false, profileKey: "local-dev; rm -rf ~" }]);
    const view = render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    expect((await screen.findByText(/^convoy connect/)).textContent).toBe("convoy connect");

    state.queries.set(profilesKey, [{ ...onlineProfile, isOnline: false, profileKey: "local-dev" }]);
    view.rerender(<OnboardingWizard />);
    expect(screen.getByText(/^convoy connect/).textContent).toBe("convoy connect --profile local-dev");
  });

  test("tells apart two machines with the same name and folder by host", async () => {
    state.queries.set(getFunctionName(api.cli.profiles.listByProject), [
      { ...onlineProfile, hostname: "host-a" },
      { ...onlineProfile, _id: "prof2", hostname: "host-b" },
    ]);
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());

    expect(await screen.findByRole("radio", { name: /host-a/ })).toBeDefined();
    expect(screen.getByRole("radio", { name: /host-b/ })).toBeDefined();
  });

  test("an untouched tab writes nothing back over names saved elsewhere, and previews the saved name", async () => {
    const view = render(<OnboardingWizard />);
    state.queries.set(getFunctionName(api.users.core.getSetup), { ...setup, project: { ...setup.project, name: "Orbit", alias: "ORB" } });
    view.rerender(<OnboardingWizard />);

    fireEvent.click(continueButton());

    await screen.findByRole("heading", { name: "Connect your machine" });
    expect(mutation(api.projects.core.updateAlias)).not.toHaveBeenCalled();
    expect(mutation(api.projects.core.update)).not.toHaveBeenCalled();
    expect(screen.getByText("Orbit")).toBeDefined();
  });

  test("selects the folder command when the clipboard is unavailable", async () => {
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    // jsdom has no navigator.clipboard, like a plain-HTTP origin.
    fireEvent.click(await screen.findByRole("button", { name: "Copy folder command" }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalled());
    expect(window.getSelection()?.toString()).toBe('cd "/path/to/your/project"');
  });

  test("copies with the selection fallback when the clipboard API is missing", async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    fireEvent.click(await screen.findByRole("button", { name: "Copy folder command" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeDefined();
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(state.toastError).not.toHaveBeenCalled();
    Reflect.deleteProperty(document, "execCommand");
  });

  test("passes an http deployment URL to convoy login and warns only on the TUI", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    render(<OnboardingWizard />);
    fireEvent.click(continueButton());
    expect(await screen.findByText("convoy login --url http://127.0.0.1:3210")).toBeDefined();
    expect(screen.queryByText(/only accepts an HTTPS URL/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "TUI" }));
    expect(screen.getByText("convoy tui")).toBeDefined();
    expect(screen.getByText(/only accepts an HTTPS URL/)).toBeDefined();
    vi.unstubAllEnvs();
  });

  test("leaves for the organization picker once setup has ended", async () => {
    state.queries.set(getFunctionName(api.users.core.getSetup), null);
    render(<OnboardingWizard />);
    await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/o/", { scroll: false }));
  });
});
