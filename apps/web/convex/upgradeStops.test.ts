import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import manifest from "./upgradeStops.json";

const git = (...args: string[]) => spawnSync("git", args, { cwd: __dirname, encoding: "utf8" });
// CI checks out full history for this; a shallow clone can't answer ancestry questions.
const shallow = git("rev-parse", "--is-shallow-repository").stdout.trim() !== "false";

/** The record names `runAll` lists at a commit: `migrations:<export>`. */
function runAllAt(commit: string) {
  const source = execFileSync("git", ["show", `${commit}:apps/web/convex/migrations.ts`], { cwd: __dirname, encoding: "utf8" });
  const list = source.match(/const RUN_ALL = \[([\s\S]*?)\];/)?.[1] ?? "";
  return [...list.matchAll(/internal\.migrations\.(\w+)/g)].map(([, name]) => `migrations:${name}`);
}

// docs/specs/automatic-migrations.md#the-manifest
describe.skipIf(shallow)("upgradeStops.json", () => {
  test("lists commits of this history, oldest first", () => {
    manifest.forEach((stop, i) => {
      expect(git("merge-base", "--is-ancestor", stop.commit, "HEAD").status, `${stop.id} is not an ancestor of HEAD`).toBe(0);
      const previous = manifest[i - 1];
      if (previous) expect(git("merge-base", "--is-ancestor", previous.commit, stop.commit).status, `${previous.id} comes after ${stop.id}`).toBe(0);
    });
  });

  test("gives each stop unique ids and the migrations its commit runs", () => {
    expect(new Set(manifest.map((stop) => stop.id)).size).toBe(manifest.length);
    for (const stop of manifest) {
      expect(stop.migrations.length, stop.id).toBeGreaterThan(0);
      expect(runAllAt(stop.commit), stop.id).toEqual(expect.arrayContaining(stop.migrations));
    }
  });

  test("a stop's tag, where fetched, points at its commit", () => {
    for (const stop of manifest) {
      const tag = git("rev-parse", "-q", "--verify", `refs/tags/${stop.id}^{commit}`).stdout.trim();
      if (tag) expect(tag, stop.id).toBe(stop.commit);
    }
  });
});
