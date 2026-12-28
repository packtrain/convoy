import { describe, expect, test } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { OfferedEnvironment } from "@/components/blocks/cli/environment-setup";
import { fullMachineName, listPlaces, type WorkingDirectorySelectorProfile } from "./places";

type Path = WorkingDirectorySelectorProfile["paths"][number];

const folder = (path: string, more: Partial<Path> = {}): Path => ({ id: path, path, label: path.split("/").at(-1)!, ...more });
const repo = (path: string, parentPathId: string, label?: string): Path => folder(path, { kind: "repo", parentPathId, ...(label && { label }) });
const profile = (name: string, paths: Path[], more: Partial<WorkingDirectorySelectorProfile> = {}): WorkingDirectorySelectorProfile =>
  ({ _id: `profile_${name}` as Id<"cliProfiles">, name, isOnline: true, paths, ...more });
const none = { profileId: "", pathId: "" };
/** Each row as the menu reads it: folder, detail, machine. */
const read = (profiles: WorkingDirectorySelectorProfile[], selected = none) =>
  listPlaces(profiles, [], selected).places.map(({ name, detail, machine }) => [name, detail, machine].filter(Boolean).join(" | "));

describe("folders and repositories", () => {
  const one = profile("laptop", [folder("/code/projects"), repo("/code/projects/web", "/code/projects")]);
  const three = profile("box", [folder("/acme"), repo("/acme/api", "/acme"), repo("/acme/web", "/acme"), repo("/acme/mobile", "/acme")]);

  test("a folder with one repository gives way to it; one with several adds a row for all of them", () => {
    expect(read([one, three])).toEqual(["web | laptop", "api | box", "web | box", "mobile | box", "All 3 repositories | box"]);
  });

  test("a one-repository folder a thread or draft already points at keeps its own row", () => {
    const { places, current } = listPlaces([one], [], { profileId: one._id, pathId: "/code/projects" });
    expect(places.map(({ name }) => name)).toEqual(["web", "projects"]);
    expect(current).toBe(places[1]);
  });

  test("a worktree belongs to its repository, or to its folder where that is the repository", () => {
    const withWorktrees = profile("box", [folder("/web"), folder("/wt/a", { kind: "worktree", parentPathId: "/web" }), ...three.paths, folder("/wt/b", { kind: "worktree", parentPathId: "/acme/api" })]);
    const current = (pathId: string) => listPlaces([withWorktrees], [], { profileId: withWorktrees._id, pathId }).current?.entry.id;
    expect(current("/wt/a")).toBe("/web");
    expect(current("/wt/b")).toBe("/acme/api");
    expect(current("/gone")).toBeUndefined();
  });

  test("a Space's folder reads as its repository, and it offers no row for all of several", () => {
    const team = { environment: { name: "GPU trainer", mode: "isolated", scope: "team" } } as const;
    expect(read([profile("os-1", [folder("/spaces/os-1", { gitRemoteUrl: "git@github.com:acme/web.git" })], team)])).toEqual(["web | GPU trainer"]);
    expect(read([{ ...three, ...team }])).toEqual(["api | GPU trainer", "web | GPU trainer", "mobile | GPU trainer"]);
  });
});

describe("names that would read the same", () => {
  test("a machine drops .local and .mynet, unless another one then has its name", () => {
    expect(read([profile("MacAir.local", [folder("/a")]), profile("gpu.mynet", [folder("/b")])])).toEqual(["a | MacAir", "b | gpu"]);
    expect(read([profile("build.local", [folder("/a")]), profile("build.mynet", [folder("/a")])])).toEqual(["a | build.local", "a | build.mynet"]);
  });

  test("same-named folders on one machine take the shortest parent path that tells them apart", () => {
    expect(read([profile("box", [folder("/code/client/web"), folder("/code/internal/web"), folder("/code/docs")])]))
      .toEqual(["web | in client | box", "web | in internal | box", "docs | box"]);
    expect(read([profile("box", [folder("/a/x/web"), folder("/b/x/web")])])).toEqual(["web | in a/x | box", "web | in b/x | box"]);
    // On two machines the machine already does.
    expect(read([profile("a", [folder("/workspace")]), profile("b", [folder("/workspace")])])).toEqual(["workspace | a", "workspace | b"]);
  });

  test("two containers on one machine holding the same path are told apart by profile key", () => {
    const environment = { name: "Local Dev", mode: "shared" } as const;
    expect(read([
      profile("1", [folder("/workspace")], { environment, profileKey: "devcontainer" }),
      profile("2", [folder("/workspace")], { environment, profileKey: "os-local" }),
    ])).toEqual(["workspace | devcontainer | Local Dev", "workspace | os-local | Local Dev"]);
  });

  test("machines not set up yet are told apart by the end of their ID", () => {
    const offered = (_id: string, name: string) => ({ _id, name }) as OfferedEnvironment;
    const { setups } = listPlaces([], [offered("env_mxpev", "MacBook"), offered("env_mwex1", "MacBook"), offered("env_other", "CI")], none);
    expect(setups.map(({ machine, detail }) => [machine, detail])).toEqual([["MacBook", "mxpev"], ["MacBook", "mwex1"], ["CI", undefined]]);
  });

  test("a container's ID gives way to its profile key", () => {
    expect(fullMachineName(profile("f9d69b468142", [], { profileKey: "os" }))).toBe("os");
    expect(fullMachineName(profile("mac", [], { profileKey: "os" }))).toBe("mac");
  });
});
