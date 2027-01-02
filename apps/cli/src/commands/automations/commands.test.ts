import type { Command } from "commander";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// New command group; worktree-setups/commands.test.ts calls other functions, so it cannot be extended.
const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));

vi.mock("../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd.option("--profile <name>", "Profile key").option("--project <id>", "Project ID"),
}));

import { api } from "../../convex/_generated/api.js";
import { resetCommandOptions } from "../test-helpers.js";
import { createAutomationCommand } from "./create.js";
import { limitAutomationsCommand } from "./limit.js";
import { runsAutomationCommand } from "./runs.js";
import { formatCondition, formatProblem, formatRule, printAutomation } from "./formatters.js";
import { parseWhere } from "./parsers.js";
import { automationFieldsCommand } from "./fields.js";
import { deleteAutomationCommand } from "./delete.js";
import { getAutomationCommand } from "./get.js";
import { listAutomationsCommand } from "./list.js";
import { pauseAutomationCommand, resumeAutomationCommand } from "./pause.js";
import { updateAutomationCommand } from "./update.js";
import { workspaceAutomationsCommand } from "./workspace.js";

const projects = [
  { _id: "proj_1", name: "Web", alias: "WEB", organizationId: "org_1", organizationName: "Acme", organizationSlug: "acme", role: { name: "org-owner", permissions: ["*"] } },
];
const composer = { prompt: { displayContent: "Review it." }, profileId: "profile_1", pathId: "path_1", cliType: "codex", cliModel: "gpt-5" };
const stored = {
  _id: "auto_1",
  projectId: "proj_1",
  name: "Review PRs",
  paused: false,
  trigger: { kind: "pull_request.opened", conditions: [] },
  actions: [{ kind: "start_thread", composer, background: true }],
  actingUser: { _id: "user_1", name: "Alice" },
};

function invoke(command: Command, options: Record<string, unknown>, args: unknown[] = []): Promise<void> {
  resetCommandOptions(command);
  for (const [key, value] of Object.entries(options)) command.setOptionValue(key, value);
  Reflect.set(command, "optsWithGlobals", () => ({ project: "WEB" }));
  return Reflect.get(command, "_actionHandler").call(command, args);
}

const output = () => vi.mocked(console.log).mock.calls.flat().join("\n");

describe("automations commands", () => {
  const query = vi.fn();
  const mutation = vi.fn();
  const action = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, mutation, action, subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined },
      });
    });
  });

  it("create needs --name, --on, --do, and a profile; it sends the Trigger and one Start a thread Action", async () => {
    await expect(invoke(createAutomationCommand, { on: "pr-opened", do: "thread" })).rejects.toThrow("--name is required");
    await expect(invoke(createAutomationCommand, { name: "Review", on: "push", do: "thread" })).rejects.toThrow('Invalid --on "push"');
    query.mockResolvedValueOnce(projects);
    await expect(invoke(createAutomationCommand, { name: "Review", on: "pr-opened", do: "thread" })).rejects.toThrow("--profile-id and --path-id are required");

    query.mockImplementation(async (fn: FunctionReference<"query">) => (getFunctionName(fn) === getFunctionName(api.automations.core.get) ? stored : projects));
    mutation.mockResolvedValueOnce("auto_1");
    // Without --run-in, a new worktree per run, as in the form.
    await invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", foreground: true });
    expect(mutation).toHaveBeenCalledWith(api.automations.core.create, {
      projectId: "proj_1",
      name: "Review PRs",
      trigger: { kind: "pull_request.opened", conditions: [] },
      actions: [{ kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree" }, background: false }],
    });
    expect(output()).toContain("Rule: When a pull request opens, start a thread");
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Review", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", checkScript: "exit 1", checkPath: ["acme/web=/repo"], skipReason: "No work" });
    expect(mutation.mock.lastCall?.[1]).toMatchObject({ authorizePrecheck: ["acme/web=/repo"], actions: [{ checkScript: "exit 1", skipReason: "No work" }] });
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", runIn: "local" });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      { kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "local" }, background: true },
    ]);

    // Slice 3's and slice 7's Triggers (docs/specs/automations.md#cli).
    for (const [on, kind, words] of [
      ["pr-merged", "pull_request.merged", "When a pull request is merged, start a thread"],
      ["pr-closed", "pull_request.closed", "When a pull request is closed without merging, start a thread"],
      ["checks-failed", "commit.checks_failed", "When checks fail on a branch, start a thread"],
    ] as const) {
      query.mockImplementation(async (fn: FunctionReference<"query">) =>
        getFunctionName(fn) === getFunctionName(api.automations.core.get) ? { ...stored, trigger: { kind, conditions: [] } } : projects
      );
      mutation.mockResolvedValueOnce("auto_1");
      await invoke(createAutomationCommand, { name: "On finish", on, do: "thread", profileId: "profile_1", pathId: "path_1" });
      expect(mutation.mock.lastCall?.[1].trigger).toEqual({ kind, conditions: [] });
      expect(output()).toContain(`Rule: ${words}`);
    }
  });

  it("update keeps the stored composer, and a new runtime drops the old model", async () => {
    query.mockResolvedValue(stored);
    await invoke(updateAutomationCommand, { name: "Renamed" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", name: "Renamed" });

    await invoke(updateAutomationCommand, { cliType: "claude-code" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, {
      automationId: "auto_1",
      actions: [{ kind: "start_thread", composer: { prompt: composer.prompt, profileId: "profile_1", pathId: "path_1", cliType: "claude-code" }, background: true }],
    });
    const checked = { ...stored.actions[0], checkScript: "true", skipReason: "No work" };
    query.mockResolvedValue({ ...stored, actions: [checked], lastRun: { at: 1, outcome: "skipped", reason: "precheck_failed" } });
    await invoke(getAutomationCommand, {}, ["auto_1"]);
    expect(output()).toContain('Reason when skipped: "No work"');
    expect(output()).toContain("The last precheck failed");
    await invoke(updateAutomationCommand, { checkScript: "true", checkPath: ["acme/web=/repo"], checkTimeout: 180 }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1]).toMatchObject({ actions: [{ ...checked, checkTimeoutSeconds: 180 }], authorizePrecheck: ["acme/web=/repo"] });
    await invoke(updateAutomationCommand, { checkScript: false }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual(stored.actions);
  });

  // Closest: "create needs --name, --on, --do…". These flags change nothing on the automation: they ask an admin, after it's stored.
  // Closest: "create needs --name…" and --allow below. This Trigger is looked up in the connection, and an admin has to allow it.
  it("--on connection:event finds the event and its settings by name, and says how an admin allows it", async () => {
    const setting = (name: string, label: string, over: object = {}) => ({ name, label, description: "", required: true, kind: "text", options: [], default: null, listed: false, ...over });
    const field = (path: string, label: string, kind: string) => ({ path, label, kind, options: [], listed: false });
    const fields = [field("list", "List", "name"), field("orb.tags", "Orb tags", "list"), field("orb.depth", "Orb depth", "number"), field("orb.id", "Orb ID", "id"), field("b.c", "b.c", "name"), field("b_c", "B c", "name"), field("orb_mass", "Orb mass", "number")];
    // Nothing here is about one service.
    const connections = [
      { connectionId: "conn_1", name: "Acme: Linear", provider: "linear", service: "Linear", outsiders: false, events: [{ slug: "ISSUE", name: "Issue created", description: "", version: "7", timer: true, fields: [], settings: [setting("team_id", "Team", { listed: true })] }] },
      { connectionId: "conn_2", name: "Caves", provider: "zorb", service: "Zorb", outsiders: true, events: [{ slug: "FOUND", name: "Orb found", description: "", version: "1", timer: false, fields, settings: [setting("cave", "Cave ID"), setting("depth", "Depth", { required: false })] }] },
      { connectionId: "conn_3", name: "Broken", provider: "broken", service: "Broken", outsiders: true, events: null },
    ];
    const { list, choices } = api.integrations.events;
    const is = (fn: unknown, other: FunctionReference<"query" | "action">) => getFunctionName(fn as FunctionReference<"query">) === getFunctionName(other);
    action.mockReset().mockImplementation(async (fn: unknown) => (is(fn, list) ? connections : is(fn, choices) ? [{ id: "t1", name: "Engineering" }, { id: "t2", name: "Design" }] : { waiting: true, next: "The user has to allow it." }));
    mutation.mockReset().mockResolvedValue("auto_1");
    const source = { connectionId: "conn_2", provider: "zorb", service: "Zorb", event: "FOUND", name: "Orb found", version: "1", settings: [{ name: "cave", label: "Cave ID", value: "c_1" }] };
    let now: object = { ...stored, trigger: { kind: "connection.event", conditions: [], source }, startBlock: "waiting" };
    query.mockImplementation(async (fn: FunctionReference<"query">) => (is(fn, api.automations.core.get) ? now : is(fn, api.automations.core.taskConditionOptions) ? { lists: [{ key: "list:l1", ref: "BUGS", name: "Bugs" }], labels: [] } : is(fn, api.integrations.automationTools.get) ? null : projects));
    const flags = { name: "Orbs", do: "thread", profileId: "profile_1", pathId: "path_1" };
    // The help names no service, as a project can have none of it, and says which directory such an event takes.
    const help = (flag: string) => createAutomationCommand.options.find(({ long }) => long === flag)!.description;
    expect(help("--on")).not.toMatch(/linear/i);
    expect(help("--check-path")).toContain("/path for task triggers and events of a connection");
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    try {
      await invoke(createAutomationCommand, { ...flags, on: "caves:orb-found", set: ["Cave ID=c_1"] });
      expect(mutation.mock.lastCall?.[1]).toMatchObject({ trigger: { kind: "connection.event", conditions: [], source }, attributionToken: "signed.context" });
      expect(action).toHaveBeenLastCalledWith(api.integrations.automationTools.request, { automationId: "auto_1", created: true, tools: [], attributionToken: "signed.context" });
      expect(output()).toContain('Rule: When Zorb reports "Orb found", start a thread');
      expect(output()).toContain("Set: cave=c_1");
      expect(output()).toContain("Warning: Doesn't start until a project admin allows it");
      expect(output()).toContain("The user has to allow it.");
      // A task instead, with its texts as typed.
      await invoke(createAutomationCommand, { name: "Orbs", do: "task", list: "Bugs", title: "Orb: {{event.title}}", on: "caves:orb-found", set: ["Cave ID=c_1"] });
      expect(mutation.mock.lastCall?.[1]).toMatchObject({ trigger: { source }, actions: [{ kind: "create_task", listKey: "list:l1", title: "Orb: {{event.title}}" }] });
      expect(action).toHaveBeenLastCalledWith(api.integrations.automationTools.request, expect.objectContaining({ automationId: "auto_1", tools: [] }));
      // The connection's own name has a colon, and a listed value goes by its name or its ID.
      for (const team of ["design", "t2"]) {
        await invoke(createAutomationCommand, { ...flags, on: "Acme: Linear:Issue created", set: [`team=${team}`] });
        expect(mutation.mock.lastCall?.[1].trigger.source).toMatchObject({ connectionId: "conn_1", event: "ISSUE", settings: [{ name: "team_id", value: "t2" }] });
      }
      // One that the service's own tool lists also goes by name, for the board it is set with, whatever comes first. An ID that isn't listed stays.
      const trello = { ...source, connectionId: "conn_4", provider: "trello", service: "Trello", event: "MOVED", name: "Card moved", version: "1" };
      const [board, column] = [setting("board_id", "Board", { listTool: { tool: "BOARDS", inputs: [] } }), setting("list_id", "List", { required: false, listTool: { tool: "LISTS", inputs: [{ name: "idBoard", setting: "board_id" }] } })];
      connections.push({ connectionId: "conn_4", name: "Acme Trello", provider: "trello", service: "Trello", outsiders: false, takesChosen: true, events: [{ slug: "MOVED", name: "Card moved", description: "", version: "1", timer: false, fields: [], settings: [board, column, setting("calendarId", "Calendar", { required: false })] }] } as never);
      const listed = vi.fn(async ({ setting: name }: { setting: string }) => (name === "board_id" ? [{ id: "b1", name: "Roadmap" }] : [{ id: "l1", name: "Doing" }]));
      const answer = action.getMockImplementation()!;
      action.mockImplementation(async (fn: unknown, args: never) => (is(fn, choices) ? listed(args) : answer(fn)));
      await invoke(createAutomationCommand, { ...flags, on: "Acme Trello:card-moved", set: ["list=doing", "board=Roadmap"] });
      expect(mutation.mock.lastCall?.[1].trigger.source.settings.map(({ name, value }: { name: string; value: string }) => [name, value])).toEqual([["board_id", "b1"], ["list_id", "l1"]]);
      const target = { projectId: "proj_1", connectionId: "conn_4", event: "MOVED" };
      expect(listed.mock.calls).toEqual([[{ ...target, setting: "board_id", settings: {} }], [{ ...target, setting: "list_id", settings: { board_id: "b1" } }]]);
      // A link is only a link, whatever a board is called. Convoy reads it, here and for the lists on it.
      const link = "https://trello.com/b/TsEwXyZa/plan";
      listed.mockClear().mockImplementation(async ({ setting: name }) => (name === "board_id" ? [{ id: "b9", name: link }] : [{ id: "l1", name: "Doing" }]));
      await invoke(createAutomationCommand, { ...flags, on: "Acme Trello:card-moved", set: [`board=${link}`, "list=Doing"] });
      expect(mutation.mock.lastCall?.[1].trigger.source.settings.map(({ name, value }: { name: string; value: string }) => [name, value])).toEqual([["board_id", link], ["list_id", "l1"]]);
      expect(listed.mock.calls).toEqual([[{ ...target, setting: "list_id", settings: { board_id: link } }]]);
      // Convoy knows whether that is another board, and what has to be chosen again then. An update says what it names.
      now = { ...now, trigger: { kind: "connection.event", conditions: [], source: { ...trello, settings: [{ name: "board_id", label: "Board", value: "b1" }, { name: "list_id", label: "List", value: "l1" }] } } };
      listed.mockRejectedValue(new Error("down"));
      const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await invoke(updateAutomationCommand, { set: ["board=b2"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.source.settings).toEqual([{ name: "board_id", label: "Board", value: "b2", chosen: true }, { name: "list_id", label: "List", value: "l1" }]);
      await invoke(updateAutomationCommand, { set: ["list=l1", "board=b2"] }, ["auto_1"]);
      const chosen = () => mutation.mock.lastCall?.[1].trigger.source.settings.map((item: { chosen?: boolean }) => item.chosen);
      expect(chosen()).toEqual([true, true]);
      // So it does when it couldn't read the service's tools. An older Convoy refuses to be told.
      const row = connections.at(-1)! as { takesChosen?: boolean; events: { settings: object[] }[] };
      const { settings } = row.events[0];
      row.events[0].settings = settings.map((item) => ({ ...item, listTool: undefined }));
      await invoke(updateAutomationCommand, { set: ["list=l1", "board=b2"] }, ["auto_1"]);
      expect(chosen()).toEqual([true, true]);
      row.events[0].settings = settings;
      delete row.takesChosen;
      await invoke(updateAutomationCommand, { set: ["list=l1", "board=b2"] }, ["auto_1"]);
      expect(chosen()).toEqual([undefined, undefined]);
      await invoke(updateAutomationCommand, { set: ["list=", "board=b2"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.source.settings.map(({ name }: { name: string }) => name)).toEqual(["board_id"]);
      expect(warn).toHaveBeenCalledWith(`Couldn't read what Board can be, so "b2" counts as its ID.`);
      // A name isn't an ID. Nobody would notice that the event never comes.
      await expect(invoke(updateAutomationCommand, { set: ["board=Roadmap"] }, ["auto_1"])).rejects.toThrow("Couldn't read what Board can be. Pass its ID or a link, or try again.");
      // The label was "Calendar ID" before. A link has its ID.
      await invoke(updateAutomationCommand, { set: ["board=https://trello.com/b/TsEwXyZa/plan", "list=", "calendar-id=c1"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.source.settings.map(({ name, value }: { name: string; value: string }) => [name, value])).toEqual([["board_id", "https://trello.com/b/TsEwXyZa/plan"], ["calendarId", "c1"]]);
      // A setting's own name comes before another one's old label.
      connections.at(-1)!.events[0].settings.push(setting("calendar", "Calendar ID", { required: false }) as never);
      await invoke(updateAutomationCommand, { set: ["board=b1", "calendar=c2"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.source.settings.at(-1)).toMatchObject({ name: "calendar", value: "c2" });
      // Two that are called the same need their own names.
      connections.at(-1)!.events[0].settings.push(setting("from_list_id", "Column", { required: false }) as never, setting("to_list_id", "Column", { required: false }) as never);
      await expect(invoke(updateAutomationCommand, { set: ["column=l1"] }, ["auto_1"])).rejects.toThrow('Several settings are named "column": from_list_id, to_list_id. Use one of these.');
      warn.mockRestore();
      connections.pop();
      action.mockImplementation(answer);
      now = { ...now, trigger: { kind: "connection.event", conditions: [], source } };
      // --set alone changes one setting. An edit that leaves the Trigger alone doesn't send it.
      await invoke(updateAutomationCommand, { set: ["depth=3"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.source.settings).toEqual([source.settings[0], { name: "depth", label: "Depth", value: "3" }]);
      // A setting that the catalog lost goes with the edit, or Convoy would refuse it.
      now = { ...now, startBlock: undefined, trigger: { kind: "connection.event", conditions: [], source: { ...source, settings: [...source.settings, { name: "spell", label: "Spell", value: "xyzzy" }] } } };
      await invoke(updateAutomationCommand, { set: ["cave=c_2"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.source.settings).toEqual([{ name: "cave", label: "Cave ID", value: "c_2" }]);
      // --where takes the event's own fields, by name or by path. Its "list" isn't a List of Convoy, so nothing looks it up.
      const kept = { ...source, version: "0" };
      now = { ...now, trigger: { kind: "connection.event", conditions: [], source: kept } };
      const conditions = [
        { field: "list", operator: "any_of", values: ["Now", "a+b"], label: "List" }, { field: "orb.tags", operator: "all_of", values: ["Glowing", "Old, rare"], label: "Orb tags" },
        { field: "orb.depth", operator: "at_least", values: ["3"], label: "Orb depth" }, { field: "b.c", operator: "starts_with", values: ["Gu"], label: "b.c" },
      ];
      const wheres = ["list=Now,a\\+b", "orb-tags=Glowing+Old\\, rare", "orb-depth>=3", "b.c^=Gu"];
      await invoke(updateAutomationCommand, { where: wheres }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger).toEqual({ kind: "connection.event", conditions, source: kept });
      now = { ...now, trigger: { kind: "connection.event", conditions, source: kept } };
      query.mockClear();
      await invoke(getAutomationCommand, {}, ["auto_1"]);
      // By path: a label can be another field's in a later version of the catalog.
      for (const where of ["list=Now,a\\+b", "orb.tags=Glowing+Old\\, rare", "orb.depth>=3", "b.c^=Gu"]) expect(output()).toContain(`Where: ${where}\n`);
      expect(query.mock.calls.map(([fn]) => getFunctionName(fn))).not.toContain(getFunctionName(api.automations.core.taskConditionOptions));
      // A label can read like the path of another field, which has no name of its own.
      await invoke(updateAutomationCommand, { where: ["b-c=Gus"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.conditions).toEqual([{ field: "b_c", operator: "any_of", values: ["Gus"], label: "B c" }]);
      expect(formatCondition({ field: "b_c", operator: "any_of", values: ["Gus"], label: "B c" })).toBe("b_c=Gus");
      // Without --where they stay. Those of another kind of trigger can't.
      await invoke(updateAutomationCommand, { set: ["cave=c_2"] }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger.conditions).toEqual(conditions);
      await expect(invoke(updateAutomationCommand, { on: "task-created" }, ["auto_1"])).rejects.toThrow("Its conditions are for another kind of trigger. Pass --where or --no-where.");
      await invoke(updateAutomationCommand, { on: "task-created", where: false }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1].trigger).toMatchObject({ kind: "task.created", conditions: [] });
      for (const [where, message] of [
        ["orb-id=1", '"Orb found" has no field "orb-id" to filter on. It has: list, orb-tags, orb-depth, b.c, b-c, orb-mass'],
        // A path that the catalog lost doesn't become the field that is called "Orb mass".
        ["orb.mass=1", '"Orb found" has no field "orb.mass" to filter on.'],
        ["orb-depth", 'Invalid --where "orb-depth"'],
        ["orb-tags=a,b+c", "not both"],
      ] as const) await expect(invoke(updateAutomationCommand, { where: [where] }, ["auto_1"])).rejects.toThrow(message);
      // What is stored goes by its ID. Something else with that name isn't it.
      const lost = { ...source, connectionId: "conn_9" };
      connections.push({ ...connections[1], connectionId: "conn_8", name: "conn_9" });
      now = { ...now, trigger: { kind: "connection.event", conditions: [], source: lost } };
      await expect(invoke(updateAutomationCommand, { set: ["cave=c_2"] }, ["auto_1"])).rejects.toThrow("The connection it starts on isn't available. Choose an event with --on.");
      connections.pop();
      now = { ...now, trigger: { kind: "connection.event", conditions: [], source: { ...source, event: "orb-found" } } };
      await expect(invoke(updateAutomationCommand, { set: ["cave=c_2"] }, ["auto_1"])).rejects.toThrow("The event it starts on isn't available. Choose an event with --on.");
      now = { ...now, trigger: { kind: "connection.event", conditions: [], source } };
      action.mockClear();
      // A trigger of a newer Convoy than this CLI.
      expect(formatRule({ ...now, trigger: { kind: "moon.rose", conditions: [] } } as never)).toBe("When moon.rose, start a thread");
      expect(formatProblem({ ...now, startBlock: "resource" } as never)).toBe("Its connection lost access to what it starts on");
      // The row is short, and `get` has the reason.
      const eventError = "This event couldn’t be turned on. Composio says: “Team not found.”";
      expect(formatProblem({ ...now, eventError } as never)).toBe("Its event couldn't be turned on");
      const print = vi.spyOn(console, "log").mockImplementation(() => undefined);
      printAutomation({ ...now, eventError, trigger: { ...now.trigger, source: { ...source, settings: [{ name: "hours", label: "Hours", value: ["dawn", "noon"] }] } } } as never);
      expect(print.mock.calls.flat().join("\n")).toContain("Set: hours=dawn,noon\n");
      expect(print.mock.calls.flat().join("\n")).toContain(`Warning: ${eventError}`);
      print.mockRestore();
      await invoke(updateAutomationCommand, { name: "New" }, ["auto_1"]);
      expect(mutation.mock.lastCall?.[1]).toEqual({ automationId: "auto_1", name: "New", attributionToken: "signed.context" });
      expect(action).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
    mutation.mockClear();
    // A name is stored as the ID only when nothing lists the values.
    action.mockImplementation(async (fn: unknown) => {
      if (is(fn, choices)) throw new Error("down");
      return connections;
    });
    await expect(invoke(createAutomationCommand, { ...flags, on: "conn_1:issue-created", set: ["team=Design"] })).rejects.toThrow("Couldn't read the values of Team. Try again.");
    for (const [on, set, message] of [
      ["caves:orb-lost", [], '"Caves" has no event "orb-lost"'],
      ["jira:created", [], 'Connection "jira" not found (see `connectors events`)'],
      ["broken:any", [], `Couldn't read what can happen in "Broken"`],
      ["caves:orb-found", ["size=1"], "has no setting \"size\". It has: cave, depth"],
      ["caves:orb-found", ["cave"], 'Invalid --set "cave"'],
      ["task-created", ["cave=1"], "--set is for an event of a connection"],
    ] as const) await expect(invoke(createAutomationCommand, { ...flags, on, set: [...set] })).rejects.toThrow(message);
    expect(mutation).not.toHaveBeenCalled();
  });

  // Closest: "--on connection:event finds the event…", which sends the event to create; here only its fields are read.
  it("fields prints what a prompt can name, and create and update warn on stderr about a name that the trigger doesn't have", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const named = [{ name: "title", label: "Title" }, { name: "data.priority_label", label: "Priority" }];
    let unknown: unknown = ["branch", "nope"];
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.unknownVariables)) return unknown instanceof Error ? Promise.reject(unknown) : unknown;
      return name === getFunctionName(api.automations.core.variables) ? named : name === getFunctionName(api.automations.core.get) ? stored : projects;
    });
    await expect(invoke(automationFieldsCommand, {})).rejects.toThrow("--on is required");
    await invoke(automationFieldsCommand, { on: "pr-opened" });
    expect(query).toHaveBeenLastCalledWith(api.automations.core.variables, { projectId: "proj_1", kind: "pull_request.opened" });
    expect(output()).toMatch(/\{\{event\.title\}\} +Title\n\{\{event\.data\.priority_label\}\} +Priority/);
    action.mockResolvedValue([{ connectionId: "con_1", name: "Acme", provider: "linear", service: "Linear", outsiders: false, events: [{ slug: "LINEAR_ISSUE", name: "Issue created", description: "", version: "1", timer: true, settings: [], fields: [] }] }]);
    await invoke(automationFieldsCommand, { on: "linear:issue-created" });
    expect(query).toHaveBeenLastCalledWith(api.automations.core.variables, { projectId: "proj_1", kind: "connection.event", source: { connectionId: "con_1", event: "LINEAR_ISSUE" } });

    mutation.mockResolvedValue("auto_1");
    await invoke(createAutomationCommand, { name: "Review", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", prompt: "{{event.branch}}" });
    expect(query).toHaveBeenLastCalledWith(api.automations.core.unknownVariables, { automationId: "auto_1" });
    expect(warn.mock.calls.flat().join("\n")).toContain("{{event.branch}}, {{event.nope}}");
    warn.mockClear();
    await invoke(updateAutomationCommand, { prompt: "{{event.branch}}" }, ["auto_1"]);
    expect(warn).toHaveBeenCalledTimes(1);
    // The automation is saved by then, so a failed read is no failure.
    warn.mockClear();
    unknown = new Error("offline");
    await invoke(updateAutomationCommand, { prompt: "{{event.title}}" }, ["auto_1"]);
    expect(warn).not.toHaveBeenCalled();
  });

  describe("--allow", () => {
    const connections = [
      { connectionId: "conn_1", name: "Acme: Linear", provider: "linear", service: "Linear" },
      { connectionId: "conn_2", name: "Old", provider: "notion", service: "Notion" },
      { connectionId: "conn_3", name: "New", provider: "notion", service: "Notion" },
    ];
    const shown = { connectionId: "conn_1", connection: "Acme: Linear", operation: "LINEAR_CREATE_ISSUE", name: "Create issue", destructive: false };
    let list: unknown;
    const flags = { name: "File bugs", on: "issue-opened", do: "thread", profileId: "profile_1", pathId: "path_1" };
    beforeEach(() => {
      action.mockReset().mockResolvedValue({ waiting: true, next: "The user has to allow it, on the card in this thread." });
      mutation.mockReset().mockResolvedValue("auto_1");
      list = { review: "1", paused: null, tools: [], requested: [shown] };
      query.mockImplementation(async (fn: FunctionReference<"query">) => {
        const name = getFunctionName(fn);
        if (name === getFunctionName(api.automations.core.get)) return stored;
        if (name === getFunctionName(api.integrations.connectors.list)) return connections;
        if (name !== getFunctionName(api.integrations.automationTools.get)) return projects;
        if (list instanceof Error) throw list;
        return list;
      });
    });

    it("create stores the automation, then asks for each tool with the thread it runs in", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
      // By name, by service without its case, and by ID.
      await invoke(createAutomationCommand, { ...flags, allow: ["Acme: Linear:LINEAR_CREATE_ISSUE", "linear:LINEAR_DELETE_ISSUE", "conn_2:NOTION_CREATE_PAGE"] });
      vi.unstubAllEnvs();
      expect(mutation.mock.lastCall?.[1]).not.toHaveProperty("allow");
      expect(action).toHaveBeenCalledExactlyOnceWith(api.integrations.automationTools.request, {
        automationId: "auto_1",
        created: true,
        tools: [{ connectionId: "conn_1", operation: "LINEAR_CREATE_ISSUE" }, { connectionId: "conn_1", operation: "LINEAR_DELETE_ISSUE" }, { connectionId: "conn_2", operation: "NOTION_CREATE_PAGE" }],
        attributionToken: "signed.context",
      });
      expect(output()).toContain("Waiting for an admin: Acme: Linear:LINEAR_CREATE_ISSUE");
      expect(output()).toContain("The user has to allow it, on the card in this thread.");
    });

    it("a tool that can't be read stops before anything is stored", async () => {
      for (const [allow, message] of [
        ["LINEAR_CREATE_ISSUE", 'Invalid --allow "LINEAR_CREATE_ISSUE"'],
        ["linear:", 'Invalid --allow "linear:"'],
        ["jira:JIRA_CREATE", 'Connection "jira" not found'],
        ["notion:NOTION_CREATE_PAGE", 'Several connections match "notion": conn_2 (Old), conn_3 (New)'],
      ]) await expect(invoke(createAutomationCommand, { ...flags, allow: [allow] })).rejects.toThrow(message);
      expect(mutation).not.toHaveBeenCalled();
    });

    it("a refused request keeps the automation and says how to ask again; update with only --allow changes nothing else", async () => {
      const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
      action.mockRejectedValueOnce(new Error("LINEAR_CREATE_ISSUE is off"));
      await invoke(createAutomationCommand, { ...flags, allow: ["conn_1:LINEAR_CREATE_ISSUE"] });
      expect(output()).toContain("Automation created");
      const told = warn.mock.calls.flat().join();
      expect(told).toContain("LINEAR_CREATE_ISSUE is off");
      expect(told).toContain("automations update auto_1 --allow");
      warn.mockRestore();
      mutation.mockClear();
      await invoke(updateAutomationCommand, { allow: ["conn_1:LINEAR_CREATE_ISSUE"], json: true }, ["auto_1"]);
      expect(mutation).not.toHaveBeenCalled();
      expect(action.mock.lastCall?.[1]).not.toHaveProperty("created", true);
      expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({ _id: "auto_1", integrations: { allowed: [], requested: [shown] }, request: { waiting: true } });
      await invoke(updateAutomationCommand, { name: "New", allow: ["conn_1:LINEAR_CREATE_ISSUE"] }, ["auto_1"]);
      expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", name: "New" });
    });

    it("get prints what runs without asking, and what paused it; an older server has none of it", async () => {
      list = { review: "1", paused: [{ by: "Sam", kind: "agent", name: "Triage" }], tools: [shown], requested: [] };
      await invoke(getAutomationCommand, {}, ["auto_1"]);
      expect(output()).toContain("Runs without asking: Acme: Linear:LINEAR_CREATE_ISSUE");
      expect(output()).toContain("Asks before each change until an admin approves an edit");
      vi.mocked(console.log).mockClear();
      list = new Error("Could not find public function");
      await invoke(getAutomationCommand, {}, ["auto_1"]);
      expect(output()).toContain("Review PRs");
      expect(output()).not.toContain("without asking");
    });
  });

  // Closest: "create needs --name, --on, --do…", which sends one Start a thread; this is the other Action and its pair.
  it("--do task sends Create a task with its List and label resolved, and --start-thread adds the thread; update keeps or drops them", async () => {
    const options = { lists: [{ key: "list:l1", ref: "BUGS", name: "Bugs" }], labels: [{ id: "label_1", name: "Frontend", color: "blue" }] };
    const taskStored = { ...stored, trigger: { kind: "issue.labeled", conditions: [], outsideAuthors: true }, actions: [{ kind: "create_task", listKey: "list:l1" }, { kind: "start_thread", composer, background: true }] };
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return taskStored;
      if (name === getFunctionName(api.automations.core.taskConditionOptions)) return options;
      return projects;
    });
    await expect(invoke(createAutomationCommand, { name: "Triage", on: "issue-opened", do: "task" })).rejects.toThrow("--list is required for --do task");
    await expect(invoke(createAutomationCommand, { name: "Triage", on: "pr-opened", do: "thread", list: "Bugs", profileId: "profile_1", pathId: "path_1" })).rejects.toThrow(
      "--title, --description, --list, --task-type, --label, and --start-thread are for --do task"
    );
    await expect(invoke(createAutomationCommand, { name: "Triage", on: "pr-opened", do: "task", list: "Bugs", outsideAuthors: true })).rejects.toThrow("--outside-authors is for the issue triggers");

    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Triage", on: "issue-labeled", do: "task", list: "bugs", taskType: "Bug", label: "frontend", outsideAuthors: true });
    expect(mutation.mock.lastCall?.[1]).toMatchObject({
      trigger: { kind: "issue.labeled", conditions: [], outsideAuthors: true },
      actions: [{ kind: "create_task", listKey: "list:l1", taskTypeKey: "bug", labelId: "label_1" }],
    });
    const optionReads = () => query.mock.calls.filter(([fn]) => getFunctionName(fn) === getFunctionName(api.automations.core.taskConditionOptions)).length;
    // `{{…}}` goes to the server as typed; an empty description is a choice.
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Triage", on: "issue-opened", do: "task", list: "BUGS", title: " {{event.number}}: {{event.title}} ", description: "" });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([{ kind: "create_task", listKey: "list:l1", title: "{{event.number}}: {{event.title}}", description: "" }]);
    const before = optionReads();
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Triage", on: "issue-opened", do: "task", list: "BUGS", startThread: true, profileId: "profile_1", pathId: "path_1" });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      { kind: "create_task", listKey: "list:l1" },
      { kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree" }, background: true },
    ]);
    expect(output()).toContain("Task: list BUGS");
    // The --list read names the List for printing too: one read for that create.
    expect(optionReads() - before).toBe(1);
    expect(output()).toContain("Outside authors: on");

    // A thread flag changes the stored thread and keeps the task; --no-start-thread drops the thread; --no-outside-authors turns it off.
    await invoke(updateAutomationCommand, { cliModel: "gpt-6" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toMatchObject([{ kind: "create_task", listKey: "list:l1" }, { kind: "start_thread", composer: { cliModel: "gpt-6" } }]);
    taskStored.actions[0] = { kind: "create_task", listKey: "list:l1", title: "{{event.title}}!", description: "By {{event.author}}" };
    await invoke(updateAutomationCommand, { title: false, description: "From {{event.author}}" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions[0]).toEqual({ kind: "create_task", listKey: "list:l1", title: null, description: "From {{event.author}}" });
    await invoke(updateAutomationCommand, { description: false }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions[0]).toEqual({ kind: "create_task", listKey: "list:l1", title: "{{event.title}}!", description: null });
    expect(output()).toContain("  Title: {{event.title}}!\n  Description:\n    By {{event.author}}");
    await invoke(updateAutomationCommand, { title: " " }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions[0]).toMatchObject({ title: null, description: "By {{event.author}}" });
    // Nothing to take away is no change, and a save would make the caller the member it runs as.
    taskStored.actions[0] = { kind: "create_task", listKey: "list:l1" };
    await invoke(updateAutomationCommand, { name: "Renamed", title: false, description: false }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1]).toEqual({ automationId: "auto_1", name: "Renamed" });
    await invoke(updateAutomationCommand, { startThread: false, outsideAuthors: false }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, {
      automationId: "auto_1",
      trigger: { kind: "issue.labeled", conditions: [], outsideAuthors: false },
      actions: [{ kind: "create_task", listKey: "list:l1" }],
    });
    await invoke(updateAutomationCommand, { name: "Renamed" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", name: "Renamed" });
  });

  // Closest: "--do task sends Create a task…", the other Action that is not Start a thread; a Guide keeps the composer and stores no prompt.
  it("--do guide sends Generate a PR Guide with the composer and no prompt, takes --prompt as a custom Guide prompt, refuses the agent, foreground, and task flags, and update turns a thread into one", async () => {
    const guide = { kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" }, workspace: "worktree" } };
    let current: unknown = { ...stored, actions: [guide] };
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return current;
      if (name === getFunctionName(api.agents.projectAgents.listByProject)) return [{ _id: "agent_1", name: "Reviewer" }];
      return projects;
    });
    for (const flag of [{ agent: "Reviewer" }, { foreground: true }]) {
      await expect(invoke(createAutomationCommand, { name: "Guide", on: "pr-opened", do: "guide", profileId: "profile_1", pathId: "path_1", ...flag })).rejects.toThrow(
        "--agent and --foreground are not for --do guide"
      );
    }
    await expect(invoke(createAutomationCommand, { name: "Guide", on: "pr-opened", do: "guide", taskType: "bug" })).rejects.toThrow("are for --do task");
    await expect(invoke(createAutomationCommand, { name: "Guide", on: "pr-opened", do: "guide", profileId: "profile_1", pathId: "path_1", runIn: "local" })).rejects.toThrow(
      "A Guide runs in a new worktree"
    );
    await expect(invoke(createAutomationCommand, { name: "Guide", on: "pr-opened", do: "guide" })).rejects.toThrow("--profile-id and --path-id are required");

    mutation.mockResolvedValueOnce("auto_1");
    // --no-foreground and --no-agent ask for what a Guide already is.
    await invoke(createAutomationCommand, { name: "Guide", on: "pr-opened", do: "guide", profileId: "profile_1", pathId: "path_1", foreground: false, agent: false });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      { kind: "generate_pr_guide", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree" } },
    ]);
    expect(output()).toContain("Rule: When a pull request opens, generate a PR Guide");
    expect(output()).toContain("Prompt: the project's Guide prompt");
    expect(output()).not.toContain("Background thread:");
    // --prompt replaces only the project's Guide prompt.
    mutation.mockResolvedValueOnce("auto_1");
    current = { ...stored, actions: [{ ...guide, guidePrompt: "Only check the tests." }] };
    await invoke(createAutomationCommand, { name: "Guide", on: "pr-opened", do: "guide", profileId: "profile_1", pathId: "path_1", prompt: "Only check the tests." });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      { kind: "generate_pr_guide", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree" }, guidePrompt: "Only check the tests." },
    ]);
    expect(output()).toContain("Guide prompt:\n    Only check the tests.");
    // Update keeps a stored custom prompt, and --no-prompt goes back to the project's.
    await invoke(updateAutomationCommand, { cliModel: "gpt-6" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([{ ...guide, composer: { ...guide.composer, cliModel: "gpt-6" }, guidePrompt: "Only check the tests." }]);
    // A reset beside a prompt file is a conflict, not a silent reset.
    const calls = mutation.mock.calls.length;
    await expect(invoke(updateAutomationCommand, { prompt: false, promptFile: "rules.md" }, ["auto_1"])).rejects.toThrow("Cannot use --no-prompt and --prompt-file together");
    expect(mutation.mock.calls).toHaveLength(calls);
    await invoke(updateAutomationCommand, { prompt: false }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([guide]);
    current = stored;
    await expect(invoke(updateAutomationCommand, { prompt: false }, ["auto_1"])).rejects.toThrow("--no-prompt is for --do guide");
    current = { ...stored, actions: [guide] };

    // A runtime flag changes the stored Guide; a thread's composer carries over to a Guide, its prompt dropped.
    await invoke(updateAutomationCommand, { cliModel: "gpt-6" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([{ ...guide, composer: { ...guide.composer, cliModel: "gpt-6" } }]);
    current = stored;
    await invoke(updateAutomationCommand, { do: "guide" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([guide]);
    // And back: the Guide's profile, worktree, and runtime carry over, and the server gives the thread its Trigger's prompt.
    current = { ...stored, actions: [guide] };
    await invoke(updateAutomationCommand, { do: "thread" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([{ kind: "start_thread", composer: guide.composer, background: true }]);
  });

  // Closest: the --do guide test above, whose composer names a member's profile; a project run has none.
  it("--run-as project sends a Guide with only the runtime, refuses member flags and other Actions, and update switches it", async () => {
    const projectGuide = { kind: "generate_pr_guide", composer: { cliType: "claude-code" } };
    let current: unknown = { ...stored, runAs: "project", actions: [projectGuide] };
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return current;
      if (name === getFunctionName(api.agents.projectAgents.listByProject)) return [{ _id: "agent_1", name: "Reviewer" }];
      return projects;
    });
    const base = { name: "Guide", on: "pr-opened", do: "guide", runAs: "project" };
    await expect(invoke(createAutomationCommand, { ...base, do: "thread" })).rejects.toThrow("--run-as project is for --do guide");
    for (const flag of [{ profileId: "profile_1" }, { pathId: "path_1" }, { runIn: "worktree" }, { agent: "Reviewer" }, { foreground: true }]) {
      await expect(invoke(createAutomationCommand, { ...base, ...flag })).rejects.toThrow("not for --run-as project");
    }
    await expect(invoke(createAutomationCommand, { ...base, runAs: "team" })).rejects.toThrow('Invalid --run-as "team"');
    expect(mutation).not.toHaveBeenCalled();

    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, base);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.create, {
      projectId: "proj_1", name: "Guide", trigger: { kind: "pull_request.opened", conditions: [] }, actions: [projectGuide], runAs: "project",
    });
    expect(output()).toContain("Runs as: Project");
    expect(output()).toContain("Thread: the project's workspace · new worktree · claude-code");
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { ...base, cliType: "codex", cliModel: "gpt-5", prompt: "Only the tests." });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([{ kind: "generate_pr_guide", composer: { cliType: "codex", cliModel: "gpt-5" }, guidePrompt: "Only the tests." }]);

    // Update keeps Run as when it is left out; a member's runtime carries over to a project run, and back needs a profile.
    await invoke(updateAutomationCommand, { cliModel: "opus" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", actions: [{ ...projectGuide, composer: { cliType: "claude-code", cliModel: "opus" } }] });
    await expect(invoke(updateAutomationCommand, { do: "thread" }, ["auto_1"])).rejects.toThrow("--run-as project is for --do guide");
    await expect(invoke(updateAutomationCommand, { runAs: "member" }, ["auto_1"])).rejects.toThrow("--profile-id and --path-id are required");
    await invoke(updateAutomationCommand, { runAs: "member", profileId: "profile_1", pathId: "path_1" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, {
      automationId: "auto_1", runAs: "member",
      actions: [{ kind: "generate_pr_guide", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", cliType: "claude-code", workspace: "worktree" } }],
    });
    current = { ...stored, runAs: "member", actions: [{ kind: "generate_pr_guide", composer: { ...composer, prompt: { displayContent: "" }, workspace: "worktree" } }] };
    await invoke(updateAutomationCommand, { runAs: "project" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, {
      automationId: "auto_1", runAs: "project", actions: [{ kind: "generate_pr_guide", composer: { cliType: "codex", cliModel: "gpt-5" } }],
    });
  });

  it("workspace prints the project's workspace and its state; --retry sets it up again first", async () => {
    let workspace: unknown = null;
    query.mockImplementation(async (fn: FunctionReference<"query">) => (getFunctionName(fn) === getFunctionName(api.automations.core.projectWorkspace) ? workspace : projects));
    await invoke(workspaceAutomationsCommand, {});
    expect(query).toHaveBeenLastCalledWith(api.automations.core.projectWorkspace, { projectId: "proj_1" });
    expect(output()).toContain("No project workspace yet");
    for (const [state, words] of [
      ["ready", "Runs in the project's workspace on build-01"],
      ["setting_up", "Setting up…"],
      ["waiting", "Waiting for build-01"],
      ["failed", "Setup failed: clone refused"],
    ] as const) {
      workspace = { environmentName: "build-01", state, ...(state === "failed" ? { error: "clone refused" } : {}) };
      await invoke(workspaceAutomationsCommand, {});
      expect(output()).toContain(words);
    }
    // Only a project admin reads the error, and only they retry (CR OS-2921 round 3 #6).
    workspace = { environmentName: "build-01", state: "failed" };
    await invoke(workspaceAutomationsCommand, {});
    expect(output()).toContain("Setup failed. A project admin can retry with `convoy automations workspace --retry`");
    expect(output()).not.toContain("unknown error");
    expect(mutation).not.toHaveBeenCalled();
    await invoke(workspaceAutomationsCommand, { retry: true });
    expect(mutation).toHaveBeenCalledWith(api.automations.core.retryProjectWorkspace, { projectId: "proj_1" });
  });

  // Closest: the test above, whose stored Action has no label; Convex returns fields sorted by name.
  it("a rename leaves a labeled Create a task alone; a task-only rule takes a thread only with --start-thread or --do thread, as a new one gets it", async () => {
    const sorted = { kind: "create_task", labelId: "label_1", listKey: "list:l1", taskTypeKey: "bug" };
    let current: unknown = { ...stored, trigger: { kind: "issue.opened", conditions: [] }, actions: [sorted] };
    query.mockImplementation(async (fn: FunctionReference<"query">) => (getFunctionName(fn) === getFunctionName(api.automations.core.get) ? current : projects));
    await invoke(updateAutomationCommand, { name: "Renamed" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", name: "Renamed" });
    // A thread flag with no thread to change is refused, not ignored.
    await expect(invoke(updateAutomationCommand, { prompt: "Look" }, ["auto_1"])).rejects.toThrow("--start-thread");
    await invoke(updateAutomationCommand, { startThread: true, profileId: "profile_1", pathId: "path_1" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      sorted,
      { kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree" }, background: true },
    ]);
    await invoke(updateAutomationCommand, { do: "thread", profileId: "profile_1", pathId: "path_1", runIn: "local" }, ["auto_1"]);
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      { kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "local" }, background: true },
    ]);
    current = stored;
  });

  it("list prints each rule; pause, resume, and delete call their mutations", async () => {
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce([stored]);
    await invoke(listAutomationsCommand, {});
    expect(output()).toMatch(/auto_1 {2}Review PRs\n.*When a pull request opens, start a thread/);

    query.mockResolvedValue(stored);
    await invoke(pauseAutomationCommand, {}, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.setPaused, { automationId: "auto_1", paused: true });
    await invoke(resumeAutomationCommand, {}, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.setPaused, { automationId: "auto_1", paused: false });
    await invoke(deleteAutomationCommand, {}, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.remove, { automationId: "auto_1" });
    expect(output()).toContain("Review PRs deleted");
  });

  it("--where repeats into conditions; a repository is named owner/name and sent as its ID", async () => {
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return stored;
      if (name === getFunctionName(api.automations.core.repositories)) return [{ id: "repo_1", name: "acme/web" }];
      if (name === getFunctionName(api.automations.core.taskConditionOptions)) return { lists: [{ key: "list:l1", ref: "NOW", name: "Now" }], labels: [{ id: "label_1", name: "Bug" }] };
      return projects;
    });
    // A task Trigger's List is typed by ref and sent as its list key.
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Develop", on: "task-status-changed", do: "thread", profileId: "profile_1", pathId: "path_1", where: ["list=NOW", "new-status=In Review"] });
    expect(mutation.mock.lastCall?.[1].trigger).toEqual({
      kind: "task.status_changed",
      conditions: [
        { field: "list", operator: "any_of", values: ["list:l1"] },
        { field: "new_status", operator: "any_of", values: ["In Review"] },
      ],
    });
    // A label alone reads the options too.
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Bugs", on: "task-created", do: "thread", profileId: "profile_1", pathId: "path_1", where: ["task-label=Bug"] });
    expect(mutation.mock.lastCall?.[1].trigger.conditions).toEqual([{ field: "task_label", operator: "any_of", values: ["label_1"] }]);
    mutation.mockResolvedValueOnce("auto_1");
    const where = ["repository=Acme/Web", "target-branch=main,release", "labels=bug+ui", "author=octocat", "title~login"];
    await invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", where });
    expect(mutation.mock.lastCall?.[1].trigger).toEqual({
      kind: "pull_request.opened",
      conditions: [
        { field: "repository", operator: "any_of", values: ["repo_1"] },
        { field: "target_branch", operator: "any_of", values: ["main", "release"] },
        { field: "labels", operator: "all_of", values: ["bug", "ui"] },
        { field: "author", operator: "any_of", values: ["octocat"] },
        { field: "title", operator: "contains", values: ["login"] },
      ],
    });
    await expect(
      invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", where: ["repository=acme/api"] })
    ).rejects.toThrow('Repository "acme/api" is not connected to this project. Connected: acme/web');
    await expect(invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", where: ["title"] })).rejects.toThrow(
      'Invalid --where "title"'
    );

    // On update, --where replaces the conditions and keeps the Trigger; --no-where drops them.
    await invoke(updateAutomationCommand, { where: ["title~fix"] }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, {
      automationId: "auto_1",
      trigger: { kind: "pull_request.opened", conditions: [{ field: "title", operator: "contains", values: ["fix"] }] },
    });
    query.mockResolvedValue({ ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "title", operator: "contains", values: ["fix"] }] } });
    await invoke(updateAutomationCommand, { where: false }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", trigger: { kind: "pull_request.opened", conditions: [] } });
  });

  it("runs prints each run with why it was skipped; limit prints and sets Runs per hour", async () => {
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return stored;
      if (name === getFunctionName(api.automations.core.runs))
        return {
          page: [
            { _id: "run_2", at: 0, aboutLabel: "acme/web#5 PR 5", outcome: "skipped", reason: "unavailable", missing: "cli_profile", actingUserName: "Bob" },
            { _id: "run_1", at: 0, aboutLabel: "acme/web#4 PR 4", outcome: "ran", taskId: "task_1", taskRef: "WEB-12", threadId: "thread_1" },
            { _id: "run_3", at: 0, aboutLabel: "acme/web#6 PR 6", outcome: "queued" },
            { _id: "run_4", at: 0, aboutLabel: "acme/web#7 PR 7", outcome: "skipped", reason: "unavailable", missing: "workspace" },
            { _id: "run_5", at: 0, aboutLabel: "acme/web#8 PR 8", outcome: "skipped", reason: "unavailable", missing: "grant" },
            { _id: "run_6", at: 0, aboutLabel: "ENG-7 Login fails", outcome: "skipped", reason: "precheck", error: "this item already has its task", taskId: "task_1", taskRef: "WEB-12" },
          ],
          isDone: true,
          continueCursor: "",
        };
      if (name === getFunctionName(api.automations.core.runLimit)) return { runsPerHour: 100, canChange: true };
      return projects;
    });
    await invoke(runsAutomationCommand, { limit: "5" }, ["auto_1"]);
    expect(query).toHaveBeenCalledWith(api.automations.core.runs, { automationId: "auto_1", paginationOpts: { numItems: 5, cursor: null } });
    // Each run names the member it ran as, not today's Acting user.
    expect(output()).toContain("acme/web#5 PR 5\n    skipped: Bob's CLI profile is gone");
    expect(output()).toContain("acme/web#4 PR 4\n    ran · task WEB-12 · thread thread_1");
    // A project run waits for, or is skipped for, the project's workspace and grant.
    expect(output()).toContain("acme/web#6 PR 6\n    queued: waiting for the project's workspace");
    expect(output()).toContain("acme/web#7 PR 7\n    skipped: The project's workspace is not ready");
    expect(output()).toContain("acme/web#8 PR 8\n    skipped: The project's grant for this automation is gone");
    expect(output()).toContain("ENG-7 Login fails\n    skipped: this item already has its task · task WEB-12");
    await expect(invoke(runsAutomationCommand, { limit: "500" }, ["auto_1"])).rejects.toThrow("--limit must be a whole number from 1 to 100");

    await invoke(limitAutomationsCommand, {});
    expect(output()).toContain("Runs per hour: 100");
    await invoke(limitAutomationsCommand, {}, ["2"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.setRunLimit, { projectId: "proj_1", runsPerHour: 2 });
  });

  it("+ means all of on labels only; a backslash keeps a literal separator, and get prints conditions back the same way", () => {
    const options = {
      repositories: [{ id: "repo_1", name: "acme/web" }],
      lists: [{ key: "list:l1", ref: "NOW", name: "Now" }],
      labels: [{ id: "label_1", name: "UI" }],
    };
    expect(parseWhere("task-label=ui", options)).toEqual({ field: "task_label", operator: "any_of", values: ["label_1"] });
    expect(parseWhere("labels=c\\+\\+", options)).toEqual({ field: "labels", operator: "any_of", values: ["c++"] });
    expect(parseWhere("target-branch=release+hotfix", options)).toEqual({ field: "target_branch", operator: "any_of", values: ["release+hotfix"] });
    expect(parseWhere("labels=a\\,b,c", options)).toEqual({ field: "labels", operator: "any_of", values: ["a,b", "c"] });
    // A backslash before anything else is part of the name.
    expect(parseWhere("labels=team\\ops", options)).toEqual({ field: "labels", operator: "any_of", values: ["team\\ops"] });
    expect(parseWhere("labels=a\\\\", options)).toEqual({ field: "labels", operator: "any_of", values: ["a\\"] });
    expect(() => parseWhere("labels=a+", options)).toThrow('Invalid --where "labels=a+"');
    expect(() => parseWhere("labels=a+b,c", options)).toThrow("Use either , (one of) or + (all of)");
    for (const condition of [
      { field: "labels", operator: "all_of" as const, values: ["c++", "a,b"] },
      { field: "target_branch", operator: "any_of" as const, values: ["release+hotfix", "main"] },
      { field: "title", operator: "contains" as const, values: ["a, b + c"] },
      { field: "title", operator: "ends_with" as const, values: ["fix"] },
      { field: "target_branch", operator: "starts_with" as const, values: ["release/"] },
      { field: "target_branch", operator: "contains" as const, values: ["hot"] },
      { field: "repository", operator: "any_of" as const, values: ["repo_1"] },
      { field: "list", operator: "any_of" as const, values: ["list:l1"] },
      { field: "task_label", operator: "any_of" as const, values: ["label_1"] },
      { field: "new_status", operator: "any_of" as const, values: ["In Review", "Done"] },
    ]) {
      expect(parseWhere(formatCondition(condition, options), options)).toEqual(condition);
    }
    expect(formatCondition({ field: "repository", operator: "any_of", values: ["repo_1"] }, options)).toBe("repository=acme/web");
    // A List is typed by its ref or name, a label by its name, ignoring case.
    expect(formatCondition({ field: "list", operator: "any_of", values: ["list:l1"] }, options)).toBe("list=NOW");
    expect(parseWhere("list=now,Now", options)).toEqual({ field: "list", operator: "any_of", values: ["list:l1", "list:l1"] });
    expect(parseWhere("old-status=To Do", options)).toEqual({ field: "old_status", operator: "any_of", values: ["To Do"] });
    expect(() => parseWhere("list=Later", options)).toThrow('List "Later" not found. Lists: NOW.');
    expect(() => parseWhere("constructor=x", options)).not.toThrow();
    // A ref wins over another List's name, in either order, so a printed rule pastes back to its own List.
    const colliding = [{ key: "list:a", ref: "SPRINT", name: "Now" }, { key: "list:b", ref: "NOW", name: "Current work" }, { key: "system:backlog", ref: "BACKLOG", name: "Backlog" }];
    for (const lists of [colliding, [...colliding].reverse()]) {
      const named = { ...options, lists };
      expect(parseWhere(formatCondition({ field: "list", operator: "any_of", values: ["list:b"] }, named), named).values).toEqual(["list:b"]);
      expect(parseWhere("list=now", named).values).toEqual(["list:b"]);
      expect(parseWhere("list=Current work", named).values).toEqual(["list:b"]);
    }
    expect(parseWhere("target-branch^=release/", options)).toEqual({ field: "target_branch", operator: "starts_with", values: ["release/"] });
    expect(parseWhere("title$=fix", options)).toEqual({ field: "title", operator: "ends_with", values: ["fix"] });
  });

  it("Commander collects repeated --where; --no-where is on update only and drops the conditions", async () => {
    const parse = async (command: Command, argv: string[]) => {
      resetCommandOptions(command);
      await command.parseAsync(argv, { from: "user" });
      return command.opts();
    };
    query.mockResolvedValue(stored);
    expect((await parse(updateAutomationCommand, ["auto_1", "--where", "title~a", "--where", "labels=b"])).where).toEqual(["title~a", "labels=b"]);
    expect((await parse(updateAutomationCommand, ["auto_1", "--no-where", "--where", "title~a"])).where).toEqual(["title~a"]);
    expect((await parse(updateAutomationCommand, ["auto_1", "--no-where"])).where).toBe(false);
    // Neither flag keeps the stored conditions: a fresh command, since resetting options rewrites the defaults.
    vi.resetModules();
    const fresh = await import("./update.js");
    expect(fresh.updateAutomationCommand.getOptionValue("where")).toBeUndefined();
    expect(createAutomationCommand.options.some((option) => option.long === "--no-where")).toBe(false);
  });

  it("list shows each rule's conditions", async () => {
    const filtered = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "target_branch", operator: "any_of", values: ["main"] }] } };
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce([filtered]).mockResolvedValueOnce([]);
    await invoke(listAutomationsCommand, {});
    expect(output()).toContain("where target-branch=main");
  });

  it("repository names for printing come from the parse, a failed lookup only drops them, and JSON reads none", async () => {
    const repositories = vi.fn(async () => [{ id: "repo_1", name: "acme/web" }]);
    const withRepository = { ...stored, trigger: { kind: "pull_request.opened", conditions: [{ field: "repository", operator: "any_of", values: ["repo_1"] }] } };
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return withRepository;
      if (name === getFunctionName(api.automations.core.repositories)) return repositories();
      if (name === getFunctionName(api.automations.core.list)) return [withRepository];
      return projects;
    });
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", where: ["repository=acme/web"] });
    expect(repositories).toHaveBeenCalledTimes(1);
    expect(output()).toContain("Where: repository=acme/web");

    // A write that saved still succeeds when the names cannot be read; the ID stands in.
    repositories.mockRejectedValueOnce(new Error("offline"));
    await invoke(getAutomationCommand, {}, ["auto_1"]);
    expect(output()).toContain("Where: repository=repo_1");

    repositories.mockClear();
    await invoke(getAutomationCommand, { output: "json" }, ["auto_1"]);
    await invoke(listAutomationsCommand, { output: "json" });
    expect(repositories).not.toHaveBeenCalled();
  });

  // Closest: "list shows each rule's conditions"; a row prints no task target, so a task-only rule reads no Lists.
  it("list reads no Lists for a task-only rule with no conditions", async () => {
    const taskOnly = { ...stored, trigger: { kind: "issue.opened", conditions: [] }, actions: [{ kind: "create_task", listKey: "list:l1" }] };
    query.mockImplementation(async (fn: FunctionReference<"query">) => (getFunctionName(fn) === getFunctionName(api.automations.core.list) ? [taskOnly] : projects));
    await invoke(listAutomationsCommand, {});
    expect(query.mock.calls.some(([fn]) => getFunctionName(fn) === getFunctionName(api.automations.core.taskConditionOptions))).toBe(false);
    expect(output()).toContain("When an issue opens, create a task");
  });

  // Closest: the test above, whose names come from `--where`; here `--list` reads the Lists and the repository is still named.
  it("changing only --list on a repository-filtered rule still prints the repository by name, reading it once", async () => {
    const repositories = vi.fn(async () => [{ id: "repo_1", name: "acme/web" }]);
    const rule = {
      ...stored,
      trigger: { kind: "issue.opened", conditions: [{ field: "repository", operator: "any_of", values: ["repo_1"] }] },
      actions: [{ kind: "create_task", listKey: "list:l1" }],
    };
    query.mockImplementation(async (fn: FunctionReference<"query">) => {
      const name = getFunctionName(fn);
      if (name === getFunctionName(api.automations.core.get)) return rule;
      if (name === getFunctionName(api.automations.core.repositories)) return repositories();
      if (name === getFunctionName(api.automations.core.taskConditionOptions)) return { lists: [{ key: "list:l1", ref: "BUGS", name: "Bugs" }, { key: "list:l2", ref: "NOW", name: "Now" }], labels: [] };
      return projects;
    });
    await invoke(updateAutomationCommand, { list: "Now" }, ["auto_1"]);
    expect(output()).toContain("Where: repository=acme/web");
    expect(repositories).toHaveBeenCalledTimes(1);
  });
});
