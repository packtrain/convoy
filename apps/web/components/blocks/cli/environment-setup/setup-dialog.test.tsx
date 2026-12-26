/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/cli/errors";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SetupDialog } from "./setup-dialog";

const pending = vi.hoisted(() => new Map<string, (value: { profileKey: string; folder?: string; cloneUrl?: string }) => void>());
const create = vi.hoisted(() => vi.fn(async (): Promise<string> => "request_1"));
const createManaged = vi.hoisted(() => vi.fn(async (): Promise<string> => "request_1"));
const remove = vi.hoisted(() => vi.fn(async () => null));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("convex/react", () => ({
  useMutation: (mutation: string) => (mutation === "create" ? create : mutation === "createManaged" ? createManaged : remove),
  useConvex: () => ({
    query: (_query: unknown, args: { environmentId: string }) => new Promise((resolve) => pending.set(args.environmentId, resolve)),
  }),
}));
vi.mock("@/convex/_generated/api", () => ({ api: { cli: { setupRequests: { defaults: "defaults", create: "create", createManaged: "createManaged", remove: "remove" } } } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useOptionalCurrentOrgProject: () => ({ organizationSlug: "acme" }) }));
vi.mock("@/lib/navigation", async (actual) => ({
  ...(await actual<typeof import("@/lib/navigation")>()),
  AppLink: ({ href, children, ...props }: { href: { pathname: string }; children: ReactNode }) => <a href={href.pathname} {...props}>{children}</a>,
}));

// Radix Select calls these, which jsdom lacks.
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;
/** Pick in the Source dropdown; focus settles after the menu unmounts. */
async function chooseSource(name: "Empty folder" | "Clone from URL") {
  fireEvent.click(screen.getByRole("combobox", { name: "Source" }));
  await act(async () => { fireEvent.click(screen.getByRole("option", { name })); });
}
const source = () => screen.getByRole("combobox", { name: "Source" }).textContent;

afterEach(() => {
  cleanup();
  pending.clear();
  create.mockReset().mockResolvedValue("request_1");
  createManaged.mockClear();
  remove.mockClear();
  toast.error.mockClear();
  toast.success.mockClear();
});

const environment = (id: string) => ({ _id: id as Id<"environments">, name: id, mode: "shared" as const, scope: "user" as const, isOnline: true, loadLevel: undefined, request: null });
const failed = { ...environment("old-mac"), request: { _id: "r1" as Id<"setupRequests">, status: "failed" as const, error: "Workspace overlaps an existing profile.", profileKey: "mfp", folder: "~/convoy/mfp", cloneUrl: undefined } };
const mac = { ...environment("mac"), managed: true as const };
const projectId = "project_1" as Id<"projects">;

test("a closed popup's late defaults never fill the next one (CR #6)", async () => {
  const view = render(<SetupDialog projectId={projectId} projectName="Alpha" environment={environment("a")} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  view.rerender(<SetupDialog projectId={projectId} projectName="Alpha" environment={null} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  view.rerender(<SetupDialog projectId={projectId} projectName="Alpha" environment={environment("b")} onClose={vi.fn()} onSubmitted={vi.fn()} />);

  await act(async () => { pending.get("a")!({ profileKey: "from-a", folder: "~/convoy/from-a" }); });
  expect((screen.getByLabelText("Project folder") as HTMLInputElement).value).toBe("");
  await act(async () => { pending.get("b")!({ profileKey: "from-b", folder: "~/convoy/from-b" }); });
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect((screen.getByLabelText("Profile key") as HTMLInputElement).value).toBe("from-b");
  expect((screen.getByLabelText("Project folder") as HTMLInputElement).value).toBe("~/convoy/from-b");
});

test("Folder takes focus once the defaults arrive (UX round 1)", async () => {
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={environment("a")} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("a")!({ profileKey: "a", folder: "~/convoy/a" }); });
  expect(document.activeElement).toBe(screen.getByLabelText("Project folder"));
});

// Closest test, "Folder takes focus once the defaults arrive", covers an untouched popup; here the user moved first.
test("late defaults leave focus where the user moved it (OS-2668 UX round 1)", async () => {
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={{ ...environment("box"), mode: "isolated" }} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  const advanced = screen.getByRole("button", { name: "Advanced" });
  advanced.focus();
  fireEvent.keyDown(advanced, { key: " " });
  await act(async () => { pending.get("box")!({ profileKey: "alpha" }); });
  expect(document.activeElement).toBe(advanced);
});

test("late defaults leave focus on Close while it is pressed, outside the form (OS-2668 UX round 2)", async () => {
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={{ ...environment("box"), mode: "isolated" }} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  const close = screen.getByRole("button", { name: "Close" });
  fireEvent.pointerDown(close);
  close.focus();
  await act(async () => { pending.get("box")!({ profileKey: "alpha" }); });
  expect(document.activeElement).toBe(close);
});

test("a rejected folder is marked on the field, not toasted (UX round 1)", async () => {
  create.mockRejectedValue(new ConvexError(errors.SETUP_FOLDER_INVALID));
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });

  const folder = screen.getByLabelText("Project folder");
  expect(folder.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(folder.getAttribute("aria-describedby")!)?.textContent).toBe(errors.SETUP_FOLDER_INVALID);
  expect(document.activeElement).toBe(folder);
  expect(toast.error).not.toHaveBeenCalled();
});

test("a taken profile key is marked on the key field (UX round 1)", async () => {
  create.mockRejectedValue(new ConvexError(errors.SETUP_PROFILE_KEY_TAKEN));
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  const key = screen.getByLabelText("Profile key");
  expect(key.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("Project folder").getAttribute("aria-invalid")).toBeNull();
  // The error sits right under the field, above its hint, and is read first.
  const [error, hint] = key.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!);
  expect(error.textContent).toBe(errors.SETUP_PROFILE_KEY_TAKEN);
  expect(error.nextElementSibling).toBe(hint);
});

test("Retry names itself, shows why the last attempt failed and can discard it (UX rounds 1, 2)", async () => {
  const onClose = vi.fn();
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={onClose} onSubmitted={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "Retry setup on old-mac" })).toBeDefined();
  // Labeled as the last attempt, so it doesn't read as a problem with the current choice (OS-2675 UX round 1).
  expect(screen.getByRole("alert").textContent).toContain("Last attempt: Workspace overlaps an existing profile.");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard setup" })); });
  expect(remove).toHaveBeenCalledWith({ requestId: "r1" });
  expect(onClose).toHaveBeenCalled();
});

test("a submitted setup confirms it was sent (UX round 1)", async () => {
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  expect(toast.success).toHaveBeenCalledWith("Setting up old-mac");
});

test("a field error clears once that field is edited (UX round 2)", async () => {
  create.mockRejectedValue(new ConvexError(errors.SETUP_FOLDER_INVALID));
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  fireEvent.change(screen.getByLabelText("Project folder"), { target: { value: "~/convoy/x" } });
  expect(screen.getByLabelText("Project folder").getAttribute("aria-invalid")).toBeNull();
  expect(screen.queryByText(errors.SETUP_FOLDER_INVALID)).toBeNull();
});

test("the popup asks only for the folder: it names the project, explains the folder on demand and folds the key away (OS-2298)", async () => {
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={environment("mbp")} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("mbp")!({ profileKey: "alpha", folder: "~/convoy/alpha" }); });
  expect(screen.getByRole("heading", { name: "Set up Alpha on mbp" })).toBeDefined();
  expect(source()).toBe("Empty folder");
  expect(screen.queryByLabelText("Repository URL")).toBeNull();
  expect(screen.queryByLabelText("Profile key")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "About the project folder" }));
  expect(screen.getByText("The folder on mbp where this project's threads run. If it already exists, Convoy uses it as it is.")).toBeDefined();

  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect(document.getElementById("environment-setup-key-hint")?.textContent).toBe("Names this setup in CLI commands, like convoy connect --profile alpha.");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
  expect(create).toHaveBeenCalledWith({ environmentId: "mbp", projectId, folder: "~/convoy/alpha", profileKey: "alpha" });
});

test("a taken key opens Advanced, so the error is never hidden (OS-2298)", async () => {
  create.mockRejectedValue(new ConvexError(errors.SETUP_PROFILE_KEY_TAKEN));
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={environment("mbp")} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("mbp")!({ profileKey: "alpha", folder: "~/convoy/alpha" }); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
  const key = screen.getByLabelText("Profile key");
  expect(key.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(key);
  // A rejected key is not echoed as a command (OS-2668 UX round 1).
  expect(document.getElementById("environment-setup-key-hint")?.textContent).toBe("Names this setup in CLI commands, like convoy connect --profile <key>.");
});

// Closest test, "the popup asks only for the folder", covers the empty-folder source; this one covers Clone.
test("Clone from URL adds only the URL field, prefilled; the folder help says it must be empty; Retry keeps the clone (OS-2299)", async () => {
  create.mockRejectedValueOnce(new ConvexError(errors.SETUP_CLONE_URL_INVALID));
  const view = render(<SetupDialog projectId={projectId} projectName="Alpha" environment={environment("mbp")} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("mbp")!({ profileKey: "alpha", folder: "~/convoy/alpha", cloneUrl: "https://github.com/acme/alpha.git" }); });
  await chooseSource("Clone from URL");
  const url = screen.getByLabelText("Repository URL") as HTMLInputElement;
  expect(url.value).toBe("https://github.com/acme/alpha.git");
  expect(document.activeElement).toBe(url);
  expect(screen.queryByLabelText("Profile key")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "About the project folder" }));
  expect(screen.getByText("The folder on mbp where this project's threads run. Convoy clones the repository into it, so it must be missing or empty.")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "About the project folder" }));

  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
  expect(create).toHaveBeenLastCalledWith({ environmentId: "mbp", projectId, folder: "~/convoy/alpha", profileKey: "alpha", cloneUrl: "https://github.com/acme/alpha.git" });
  expect(url.getAttribute("aria-invalid")).toBe("true");
  // An empty URL says what it needs instead of disabling Set up (OS-2675 UX round 1).
  fireEvent.change(url, { target: { value: "" } });
  create.mockClear();
  // By text: the button's name still carries its fading spinner.
  await act(async () => { fireEvent.click(screen.getByText("Set up").closest("button")!); });
  expect(create).not.toHaveBeenCalled();
  expect(url.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText("Enter the repository's URL, like https://github.com/acme/app.git.")).toBeDefined();

  view.rerender(<SetupDialog projectId={projectId} projectName="Alpha" environment={{ ...failed, request: { ...failed.request, cloneUrl: "https://github.com/acme/mfp.git" } }} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  expect(source()).toBe("Clone from URL");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  expect(create).toHaveBeenLastCalledWith({ environmentId: "old-mac", projectId, folder: "~/convoy/mfp", profileKey: "mfp", cloneUrl: "https://github.com/acme/mfp.git" });
});

// Closest test, "the popup asks only for the folder", is shared mode; isolated has no folder field.
test("isolated: the source and the key, which names the folder; Set up takes focus and the request carries no folder (OS-2668, OS-2675)", async () => {
  const isolated = { ...environment("box"), mode: "isolated" as const };
  const view = render(<SetupDialog projectId={projectId} projectName="Alpha" projectAlias="AL" environment={isolated} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("box")!({ profileKey: "alpha", cloneUrl: "https://github.com/acme/alpha.git" }); });
  // Says what Set up does with Advanced closed (UX round 1).
  const description = screen.getByText("Convoy creates an empty folder for this project in the workspace on box.");
  expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBe(description.id);
  expect(screen.queryByLabelText("Project folder")).toBeNull();
  expect(document.activeElement).toBe(screen.getByText("Set up").closest("button"));

  // Clone from URL (OS-2675), prefilled as on shared; a private GitHub repository needs the project's integration.
  await chooseSource("Clone from URL");
  expect((screen.getByLabelText("Repository URL") as HTMLInputElement).value).toBe("https://github.com/acme/alpha.git");
  expect(description.textContent).toBe("Convoy clones the repository into a new folder for this project in the workspace on box.");
  expect(document.getElementById("environment-setup-url-hint")?.textContent)
    .toBe("A private GitHub repository clones only when it is connected to this project in Integrations settings.");
  // The hint links the page it names (OS-2675 UX round 1).
  const link = screen.getByRole("link", { name: "Integrations settings" });
  expect(link.getAttribute("href")).toBe("/o/acme/AL/settings/integrations/github");
  // In a new tab, so the popup and the typed URL stay (UX round 2).
  expect(link.getAttribute("target")).toBe("_blank");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
  expect(create).toHaveBeenLastCalledWith({ environmentId: "box", projectId, profileKey: "alpha", cloneUrl: "https://github.com/acme/alpha.git" });
  await chooseSource("Empty folder");
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect(document.getElementById("environment-setup-key-hint")?.textContent)
    .toBe("Names this setup and its folder in the workspace. CLI commands use it, like convoy connect --profile alpha.");

  await act(async () => { fireEvent.click(screen.getByText("Set up").closest("button")!); });
  expect(create).toHaveBeenLastCalledWith({ environmentId: "box", projectId, profileKey: "alpha" });

  // Retry focuses Retry, not the Discard button above it (UX round 1), without scrolling a short popup
  // past its title (OS-2675 UX round 2).
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  view.rerender(<SetupDialog projectId={projectId} projectName="Alpha" environment={{ ...failed, mode: "isolated" }} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  expect(document.activeElement).toBe(screen.getByText("Retry").closest("button"));
  expect(focus.mock.calls.every(([options]) => options?.preventScroll)).toBe(true);
  focus.mockRestore();
});

// New case: every test above sends the form's values; here an untouched popup leaves the folder to the computer.
test("a computer Convoy Desktop connected shows its folder, and Set up sends no folder, key or URL (OS-3155)", async () => {
  const onSubmitted = vi.fn();
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={{ ...mac, isOnline: false }} onClose={vi.fn()} onSubmitted={onSubmitted} />);
  await act(async () => { pending.get("mac")!({ profileKey: "alpha", folder: "~/Documents/Convoy/Alpha" }); });
  const dialog = screen.getByRole("dialog", { name: "Set up Alpha on mac" });
  expect((screen.getByLabelText("Project folder") as HTMLInputElement).value).toBe("~/Documents/Convoy/Alpha");
  expect(dialog.textContent).toContain("mac is offline. Setup starts when it is back online.");
  // Source and key are for the few who need them.
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set up" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
  expect(createManaged).toHaveBeenCalledWith({ environmentId: "mac", projectId });
  expect(create).not.toHaveBeenCalled();
  expect(onSubmitted).toHaveBeenCalledWith("mac");
});

test("on that computer an edited folder or a clone URL is sent from the same popup (OS-3155)", async () => {
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={mac} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("mac")!({ profileKey: "alpha", folder: "~/Documents/Convoy/Alpha" }); });
  fireEvent.change(screen.getByLabelText("Project folder"), { target: { value: "~/code/alpha" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
  expect(create).toHaveBeenLastCalledWith({ environmentId: "mac", projectId, profileKey: "alpha", folder: "~/code/alpha" });

  fireEvent.change(screen.getByLabelText("Project folder"), { target: { value: "~/Documents/Convoy/Alpha" } });
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  // The computer names its own setup, so there is no key to show until the folder or a clone is chosen here.
  expect(screen.queryByLabelText("Profile key")).toBeNull();
  await chooseSource("Clone from URL");
  expect(screen.getByLabelText("Profile key")).toBeDefined();
  // A missing URL is never hidden behind a closed Advanced.
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  await act(async () => { fireEvent.click(screen.getByText("Set up").closest("button")!); });
  expect(document.activeElement).toBe(screen.getByLabelText("Repository URL"));
  fireEvent.change(screen.getByLabelText("Repository URL"), { target: { value: "https://github.com/acme/alpha.git" } });
  await act(async () => { fireEvent.click(screen.getByText("Set up").closest("button")!); });
  expect(create).toHaveBeenLastCalledWith({ environmentId: "mac", projectId, profileKey: "alpha", folder: "~/Documents/Convoy/Alpha", cloneUrl: "https://github.com/acme/alpha.git" });
  expect(createManaged).not.toHaveBeenCalled();
});

test("a failed setup on that computer retries the same way: its own folder, or the one chosen before (OS-3155)", async () => {
  const own = { ...mac, request: { ...failed.request, profileKey: "desktop", folder: undefined, error: "Disk full" } };
  const view = render(<SetupDialog projectId={projectId} projectName="Alpha" environment={own} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { pending.get("mac")!({ profileKey: "alpha", folder: "~/Documents/Convoy/Alpha" }); });
  expect(screen.getByRole("heading", { name: "Retry setup on mac" })).toBeDefined();
  expect(screen.getByRole("alert").textContent).toContain("Last attempt: Disk full");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  expect(createManaged).toHaveBeenCalledWith({ environmentId: "mac", projectId });
  createManaged.mockClear();

  view.rerender(<SetupDialog projectId={projectId} projectName="Alpha" environment={{ ...mac, _id: "mac-2" as Id<"environments">, request: failed.request }} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  expect(create).toHaveBeenCalledWith({ environmentId: "mac-2", projectId, profileKey: "mfp", folder: "~/convoy/mfp" });
  expect(createManaged).not.toHaveBeenCalled();
});

// The tests above open the popup over a page; Quick thread opens it over its own dialog, whose focus trap wins first.
test("Set up has focus when that computer's popup opens over another dialog (OS-3155)", async () => {
  const page = (current: typeof mac | null) => (
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Quick thread</DialogTitle>
        <input aria-label="Message" />
        <SetupDialog projectId={projectId} projectName="Alpha" environment={current} onClose={vi.fn()} onSubmitted={vi.fn()} />
      </DialogContent>
    </Dialog>
  );
  const view = render(page(null));
  act(() => screen.getByLabelText("Message").focus());
  view.rerender(page(mac));
  await act(async () => { pending.get("mac")!({ profileKey: "alpha", folder: "~/Documents/Convoy/Alpha" }); });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set up" }));
});
