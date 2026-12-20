import { describe, expect, it } from "vitest";
import { Command } from "commander";
import { addGlobalOptions } from "./cli.js";

// Only `artifacts create` takes a bare --project (docs/specs/project-artifacts.md#cli).
describe("addGlobalOptions", () => {
  const parse = (cmd: Command, argv: string[]) => cmd.exitOverride().configureOutput({ writeErr: () => {} }).parse(argv, { from: "user" });

  it("needs a project value by default, so a bare --project stops before the action", () => {
    expect(() => parse(addGlobalOptions(new Command("create").option("--name <name>")), ["--name", "Plan", "--project"])).toThrow(
      /argument missing/
    );
  });

  it("takes a bare --project where the command allows it", () => {
    const cmd = addGlobalOptions(new Command("create").option("--name <name>"), "--project [id]");
    parse(cmd, ["--project", "--name", "Plan"]);
    expect(cmd.opts()).toMatchObject({ project: true, name: "Plan" });
  });

  it("never lets a bare or empty --project hide a named one", () => {
    const create = () => addGlobalOptions(new Command("create").option("--name <name>"), "--project [id]");
    const repeated = create();
    parse(repeated, ["--project", "OTHER", "--project", "--name", "Plan"]);
    expect(repeated.opts().project).toBe("OTHER");
    // An empty "$PROJECT" would otherwise fall back to the profile's project.
    expect(() => parse(create(), ["--project", "", "--name", "Plan"])).toThrow(/project ID or alias/);
    expect(() => parse(create(), ["--project=", "--name", "Plan"])).toThrow(/project ID or alias/);
  });
});
