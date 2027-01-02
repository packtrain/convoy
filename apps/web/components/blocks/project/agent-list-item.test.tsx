/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { AgentListItem } from "./agent-list-item";

afterEach(cleanup);

// OS-2521: detected repos and worktrees are not extra working directories.
test("the path summary counts configured paths only", () => {
  render(
    <AgentListItem
      onClick={() => {}}
      agent={{
        sessionId: "session_1" as Id<"cliSessions">,
        profileId: "profile_1" as Id<"cliProfiles">,
        instanceId: "instance_1",
        name: "acme",
        profileKey: "desktop-d4224319189e56f87d6a01a422fdaf6b",
        userName: "Agent",
        isOnline: true,
        paths: [
          { id: "folder", path: "/tmp/acme" },
          { id: "repo_a", path: "/tmp/acme/old-app", kind: "repo" },
          { id: "repo_b", path: "/tmp/acme/new-app", kind: "repo" },
          { id: "wt", path: "/tmp/acme-wt", kind: "worktree" },
        ],
      }}
    />
  );
  expect(screen.getByText("daf6b").title).toBe("desktop-d4224319189e56f87d6a01a422fdaf6b");
  expect(screen.getByText("/tmp/acme")).toBeTruthy();
  expect(screen.queryByText(/more/)).toBeNull();
});

// Closest test, "the path summary counts configured paths only", has no profile details; the title reads from them.
test("a profile on an environment is titled by the environment, not the machine (OS-2675), and its card shows the load", async () => {
  render(
    <AgentListItem
      onClick={() => {}}
      agent={{ sessionId: "session_1" as Id<"cliSessions">, profileId: "profile_1" as Id<"cliProfiles">, instanceId: "instance_1", name: "62be01fa6dc2", userName: "Agent", isOnline: true, paths: [] }}
      profileDetails={{ name: "62be01fa6dc2", environmentName: "iso-test", isOnline: true, runtimes: [], paths: [] }}
      load={<p>Load: busy</p>}
    />
  );
  expect(screen.getByText("iso-test")).toBeTruthy();
  expect(screen.queryByText("62be01fa6dc2")).toBeNull();
  fireEvent.focus(screen.getByRole("button"));
  expect(await screen.findByText("Load: busy")).toBeTruthy();
});
