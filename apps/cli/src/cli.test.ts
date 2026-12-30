import { describe, expect, it } from "vitest";
import { Command } from "commander";
import { addGlobalOptions, registerCommands } from "./cli.js";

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

  it("takes --workspace as --project, bare where that is allowed", () => {
    const cmd = addGlobalOptions(new Command("list"));
    parse(cmd, ["--workspace", "WEB"]);
    expect(cmd.opts()).toEqual({ project: "WEB" });
    const create = addGlobalOptions(new Command("create").option("--name <name>"), "--project [id]");
    parse(create, ["--project", "OTHER", "--workspace", "--name", "Plan"]);
    expect(create.opts()).toEqual({ project: "OTHER", name: "Plan" });
  });
});

// Commands are module singletons, so they register once.
const program = new Command();
registerCommands(program);

it("runs the project commands under their workspace names too", () => {
  const named = (name: string) => program.commands.filter((command) => [command.name(), ...command.aliases()].includes(name)).map((command) => command.name());
  expect(["workspaces", "workspace", "workspace-agents"].map(named)).toEqual([["projects"], ["project"], ["project-agents"]]);
});

it("has no command left where --workspace means anything but the project", () => {
  const visit = (command: Command): Command[] => [command, ...command.commands.flatMap(visit)];
  const flags = visit(program).flatMap((command) => command.options.filter((option) => option.long === "--workspace"));
  expect(flags.length).toBeGreaterThan(50);
  expect(new Set(flags.map((option) => option.attributeName()))).toEqual(new Set(["project"]));
});
