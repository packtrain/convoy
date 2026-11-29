/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/cli/errors";
import { SetupDialog } from "./setup-dialog";

const pending = vi.hoisted(() => new Map<string, (value: { profileKey: string; folder: string }) => void>());
const create = vi.hoisted(() => vi.fn(async (): Promise<string> => "request_1"));
const remove = vi.hoisted(() => vi.fn(async () => null));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("convex/react", () => ({
  useMutation: (mutation: string) => (mutation === "create" ? create : remove),
  useConvex: () => ({
    query: (_query: unknown, args: { environmentId: string }) => new Promise((resolve) => pending.set(args.environmentId, resolve)),
  }),
}));
vi.mock("@/convex/_generated/api", () => ({ api: { cli: { setupRequests: { defaults: "defaults", create: "create", remove: "remove" } } } }));
vi.mock("sonner", () => ({ toast }));

afterEach(() => {
  cleanup();
  pending.clear();
  create.mockReset().mockResolvedValue("request_1");
  remove.mockClear();
  toast.error.mockClear();
  toast.success.mockClear();
});

const environment = (id: string) => ({ _id: id as Id<"environments">, name: id, mode: "shared" as const, isOnline: true, request: null });
const failed = { ...environment("old-mac"), request: { _id: "r1" as Id<"setupRequests">, status: "failed" as const, error: "Workspace overlaps an existing profile.", profileKey: "mfp", folder: "~/convoy/mfp" } };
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

test("a rejected folder is marked on the field, not toasted (UX round 1)", async () => {
  create.mockRejectedValue(new ConvexError(errors.SETUP_FOLDER_INVALID));
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });

  const folder = screen.getByLabelText("Project folder");
  expect(folder.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(folder.getAttribute("aria-describedby")!.split(" ").at(-1)!)?.textContent).toBe(errors.SETUP_FOLDER_INVALID);
  expect(document.activeElement).toBe(folder);
  expect(toast.error).not.toHaveBeenCalled();
});

test("a taken profile key is marked on the key field (UX round 1)", async () => {
  create.mockRejectedValue(new ConvexError(errors.SETUP_PROFILE_KEY_TAKEN));
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={vi.fn()} onSubmitted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  expect(screen.getByLabelText("Profile key").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("Project folder").getAttribute("aria-invalid")).toBeNull();
});

test("Retry names itself, shows why the last attempt failed and can discard it (UX rounds 1, 2)", async () => {
  const onClose = vi.fn();
  render(<SetupDialog projectId={projectId} projectName="Alpha" environment={failed} onClose={onClose} onSubmitted={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "Retry setup on old-mac" })).toBeDefined();
  expect(screen.getByText("Workspace overlaps an existing profile.")).toBeDefined();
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
  expect(screen.queryByText("Source")).toBeNull();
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
});
