/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { LoadDetails } from "./load-details";
import { OverloadWarning } from "./overload-warning";
import type { Load } from "./use-load";

const offered = vi.hoisted(() => ({ environments: [] as unknown[] }));
vi.mock("convex/react", () => ({ useQuery: () => offered }));
afterEach(() => { cleanup(); offered.environments = []; });

const GB = 1024 ** 3;
const project = (id: string) => id as Id<"projects">;

test("the numbers name the bottleneck and the Docker VM, sum hidden projects, and leave out what isn't measured", () => {
  const load: Load = {
    level: "overloaded", running: 4, queued: 2, sampledAt: Date.now() - 20_000,
    totals: {
      hostKind: "docker-vm", bottleneck: { place: "host", resource: "memory" },
      environment: { cpu: { used: 1.5, total: 2 }, memory: { used: 3 * GB, total: 4 * GB }, disk: { used: 900 * GB, total: 2048 * GB }, stalled: { cpu: 0.2 } },
      host: { memory: { used: 15.5 * GB, total: 16 * GB }, stalled: { memory: 12.4 } },
      agents: { memory: { used: 2 * GB, total: 3 * GB }, stalled: { memory: 30 } },
    },
    projects: [{ projectId: project("p1"), name: "Web", memoryBytes: GB, cpuCores: 0.5, running: 3 }],
    otherProjects: { count: 2, memoryBytes: 1.5 * GB, cpuCores: undefined, running: 1 },
    other: { memoryBytes: 0.5 * GB, cpuCores: undefined },
  };
  render(<LoadDetails load={load} />);
  expect(screen.getByText("Load: overloaded")).toBeTruthy();
  expect(screen.getByText("Memory on the Docker VM is the bottleneck.")).toBeTruthy();
  expect(screen.getByText("4 running, 2 queued")).toBeTruthy();
  expect(screen.getByText("75% of 2 cores")).toBeTruthy();
  // A share too, so a nearly full disk doesn't read "1.8 TB of 1.8 TB" (UXR slices 6–9.5 round 1).
  expect(screen.getByText("900 GB of 2 TB · 44%")).toBeTruthy();
  expect(screen.getByText("memory 12%")).toBeTruthy();
  // Unbreakable, so a wrapped line never starts with a bare number.
  expect(screen.getByText("Agents' time waiting").parentElement!.textContent).toContain("memory\u00a030%");
  // CPU waited less than half a percent.
  expect(screen.getAllByText("Time spent waiting")).toHaveLength(1);
  expect(screen.getAllByRole("row").map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
    ["Workspace", "Memory", "CPU", "Running"], ["Web", "1 GB", "25%", "3"], ["Other workspaces (2)", "1.5 GB", "–", "1"], ["Outside workspaces", "512 MB", "–", "–"],
  ]);
});

test("an environment that doesn't measure still says what it runs", () => {
  render(<LoadDetails load={{ running: 1, queued: 0, projects: [], level: undefined, totals: undefined, sampledAt: undefined, otherProjects: undefined, other: undefined }} />);
  expect(screen.getByText("1 running")).toBeTruthy();
  expect(screen.getByText(/^Not measured yet/)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});

type Profile = ComponentProps<typeof OverloadWarning>["profiles"][number];
const profile = (id: string, loadLevel: NonNullable<Profile["environment"]>["loadLevel"], remotes: string[], isOnline = true): Profile => ({
  _id: id as Id<"cliProfiles">, isOnline, environmentId: `env-${id}` as Id<"environments">, environment: { name: id, loadLevel },
  paths: remotes.map((remote, index) => ({ id: `${id}-${index}`, label: remote, path: `/${remote}`, gitRemoteUrl: `https://github.com/acme/${remote}` })),
});
const warn = (profiles: Profile[], onChange = vi.fn()) =>
  render(<OverloadWarning cliType="codex" projectId={project("p1")} profiles={profiles} profileId="hot" pathId="hot-0" onChange={onChange} />);

test("the warning offers the calmest set-up environment, on the same repository, and shows only while the selected one is overloaded", () => {
  const onChange = vi.fn();
  const others = [profile("hot-too", "overloaded", ["web"]), profile("old-cli", undefined, ["web"]), profile("off", "calm", ["web"], false), profile("mild", "busy", ["web"]), profile("cool", "calm", ["docs", "web"])];
  warn([profile("hot", "overloaded", ["web"]), ...others], onChange);
  expect(screen.getByRole("status").textContent).toContain("hot is overloaded. New runs may be slow or fail.");
  fireEvent.click(screen.getByRole("button", { name: "Use cool" }));
  expect(onChange).toHaveBeenCalledWith("cool", "cool-1");
  cleanup();
  warn([profile("hot", "busy", ["web"]), ...others]);
  expect(screen.queryByRole("status")).toBeNull();
  // The level is the machine's: it is still overloaded while this member's worker restarts.
  warn([profile("hot", "overloaded", ["web"], false), ...others]);
  expect(screen.getByRole("status")).toBeTruthy();
});

const path = (id: string, gitRemoteUrl?: string, extra: Partial<Profile["paths"][number]> = {}) => ({ id, label: id, path: `/${id}`, gitRemoteUrl, ...extra });

// Closest is the test above; its remotes are equal text and its folders hold no repositories.
test("Use picks the same repository only: over HTTPS or SSH, a worktree's too, and otherwise the member picks in the menu", () => {
  const onChange = vi.fn();
  const over = (selected: Profile["paths"], pathId: string, target: Profile["paths"]) => {
    cleanup();
    render(<OverloadWarning cliType="codex" projectId={project("p1")} profiles={[{ ...profile("hot", "overloaded", []), paths: selected }, { ...profile("cool", "calm", []), paths: target }]} profileId="hot" pathId={pathId} onChange={onChange} />);
    const button = screen.queryByRole("button", { name: "Use cool" });
    // Without a button it says why: the repository isn't there, or the folder is the member's to pick (UXR slices 6–9.5 round 1).
    if (!button) { expect(screen.getByRole("status").textContent).toMatch(/cool is less loaded(, but doesn't have (web|Web|Operations)\.|\. Pick a folder on it in the environment menu\.)$/); return null; }
    fireEvent.click(button);
    return onChange.mock.lastCall![1];
  };
  const https = "https://github.com/Acme/web", ssh = "git@github.com:acme/web.git";
  const space = [path("folder"), path("docs", "git@github.com:acme/docs.git", { kind: "repo", parentPathId: "folder" }), path("web", ssh, { kind: "repo", parentPathId: "folder" })];
  expect(over([path("p", https)], "p", space)).toBe("web");
  expect(over([path("p", https), path("tree", undefined, { kind: "worktree", parentPathId: "p" })], "tree", space)).toBe("web");
  expect(over([path("p", "https://gitlab.com/acme/web")], "p", space)).toBeNull();
  // A folder that isn't a repository names nothing to match, so only a machine with one folder is clear.
  expect(over([path("p")], "p", space)).toBeNull();
  expect(over([path("p")], "p", [path("only")])).toBe("only");
  expect(over([path("p")], "p", [path("only", https)])).toBeNull();
  expect(over([path("p"), path("bare", undefined, { kind: "repo", parentPathId: "p" })], "bare", [path("only")])).toBeNull();
  // Only some hosts ignore the case of a path.
  expect(over([path("p", "git@host:/srv/Operations.git")], "p", [path("only", "git@host:/srv/operations.git")])).toBeNull();
  // Another SSH port is another server, and a path is another machine's disk.
  expect(over([path("p", "ssh://git@host:2222/acme/web")], "p", [path("only", "ssh://git@host:2223/acme/web")])).toBeNull();
  expect(over([path("p", "/srv/git/web.git")], "p", [path("only", "/srv/git/web.git")])).toBeNull();
  // So nothing says the other machine lacks it (CR UX fixes round 1 #1).
  expect(screen.getByRole("status").textContent).toContain("cool is less loaded. Pick a folder on it");
  // A remote's query can hold a credential.
  expect(over([path("p", "https://git.example/acme/Web.git?token=EXAMPLE#frag")], "p", [path("only", https)])).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("cool is less loaded, but doesn't have Web.");
});

// Closest is the calmest-environment test above, whose machines report no runtimes.
test("a machine without the draft's runtime is no suggestion, however calm", () => {
  const cool = { ...profile("cool", "calm", ["web"]), availableClis: [{ type: "claude-code" }] }, mild = { ...profile("mild", "busy", ["web"]), availableClis: [{ type: "codex" }] };
  warn([profile("hot", "overloaded", ["web"]), cool, mild]);
  expect(screen.getByRole("button", { name: "Use mild" })).toBeTruthy();
  cleanup();
  warn([profile("hot", "overloaded", ["web"]), cool]);
  expect(screen.getByRole("status").textContent).toBe("hot is overloaded. New runs may be slow or fail.");
});

test("the warning only names one that isn't set up, and suggests nothing when all are as loaded", () => {
  offered.environments = [{ _id: "e1", name: "Pending", isOnline: true, loadLevel: "calm", request: { status: "pending" } }, { _id: "e2", name: "Spare", isOnline: true, loadLevel: "calm", request: null }];
  warn([profile("hot", "overloaded", ["web"]), profile("mild", "busy", ["web"])]);
  expect(screen.getByRole("status").textContent).toContain("Spare is less loaded. Set it up in the environment menu to use it.");
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  offered.environments = [];
  warn([profile("hot", "overloaded", ["web"])]);
  expect(screen.getByRole("status").textContent).toBe("hot is overloaded. New runs may be slow or fail.");
});

// Closest is the calmest-environment test above, whose machines all have the repository or lose on level.
test("among equally calm machines it prefers one with the repository, then one to set up, over one without it", () => {
  const without = profile("bare", "calm", ["docs"]);
  warn([profile("hot", "overloaded", ["web"]), without, profile("cool", "calm", ["web"])]);
  expect(screen.getByRole("button", { name: "Use cool" })).toBeTruthy();
  cleanup();
  offered.environments = [{ _id: "e2", name: "Spare", isOnline: true, loadLevel: "calm", request: null }];
  warn([profile("hot", "overloaded", ["web"]), without]);
  expect(screen.getByRole("status").textContent).toContain("Spare is less loaded.");
  cleanup();
  // A plain folder names no repository to miss, so a machine that is ready beats one to set up (UXR slices 6–9.5 round 2).
  warn([{ ...profile("hot", "overloaded", []), paths: [path("hot-0"), path("hot-1", undefined, { kind: "repo", parentPathId: "hot-0" })] }, without]);
  expect(screen.getByRole("status").textContent).toContain("bare is less loaded. Pick a folder on it in the environment menu.");
  cleanup();
  offered.environments = [];
  warn([profile("hot", "overloaded", ["web"]), without]);
  expect(screen.getByRole("status").textContent).toContain("bare is less loaded, but doesn't have web.");
});
