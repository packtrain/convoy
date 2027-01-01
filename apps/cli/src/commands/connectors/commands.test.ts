import { expect, it, vi } from "vitest";
import type { Command } from "commander";
import { api } from "../../convex/_generated/api.js";
import { connectorsCommand } from "./index.js";

const { query, mutation, action } = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn() }));
vi.mock("../../cli.js", () => ({ addGlobalOptions: (cmd: Command) => cmd.option("--project <id>") }));
vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: (_cmd: Command, run: (context: unknown) => Promise<void>) => run({ client: { query, mutation, action }, config: {} }),
}));

it("passes the discovered IDs to a read without resolving a display name", async () => {
  for (const command of connectorsCommand.commands.filter((item) => item.name() !== "overview")) {
    expect(command.helpInformation().replace(/\s+/g, " ")).toContain("Never ask for credentials");
  }
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const projectId = "proj_web_1";
  const projects = [{ _id: projectId, alias: "WEB" }];
  const connectionId = "account_1";
  action.mockResolvedValue({ count: 12 });
  try {
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce({ accounts: [{ connectionId, agent: false }] });
    await connectorsCommand.parseAsync(["permissions", "--project", "WEB"], { from: "user" });
    expect(query).toHaveBeenCalledWith(api.integrations.connectors.settings, { projectId });
    for (const state of ["on", "off"]) {
      query.mockResolvedValueOnce(projects);
      await connectorsCommand.parseAsync(["access", "--project", "WEB", "--connection", connectionId, "--capability", "agent", "--state", state], { from: "user" });
      expect(mutation).toHaveBeenLastCalledWith(api.integrations.connectors.setAccess, { projectId, connectionId, capability: "agent", enabled: state === "on" });
    }
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce({ accounts: [{ connectionId, access: null }] });
    await connectorsCommand.parseAsync(["access", "--project", "WEB", "--connection", connectionId, "--capability", "agent", "--operation", "sentry.get_issue", "sentry.list_issues", "--state", "on"], { from: "user" });
    expect(mutation).toHaveBeenLastCalledWith(api.integrations.connectors.setAccess, expect.objectContaining({ connectionId, operations: ["sentry.get_issue", "sentry.list_issues"], enabled: true }));
    const refreshed = { options: [{ id: "north", name: "North" }], missing: [] };
    query.mockResolvedValueOnce(projects);
    action.mockResolvedValueOnce(refreshed);
    await connectorsCommand.parseAsync(["refresh", "--project", "WEB", "--connection", connectionId], { from: "user" });
    expect(action).toHaveBeenLastCalledWith(api.integrations.connectors.refresh, { projectId, connectionId });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({ connectionId, ...refreshed });
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce([{ connectionId }]).mockResolvedValueOnce(projects);
    await connectorsCommand.parseAsync(["list", "--project", "WEB"], { from: "user" });
    expect(query).toHaveBeenCalledWith(api.integrations.connectors.list, { projectId });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual([{ connectionId }]);
    await connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read", "--input", '{"issue":"ENG-1"}'], { from: "user" });
    expect(action).toHaveBeenCalledWith(api.integrations.connectors.execute, expect.objectContaining({ projectId, connectionId, resourceId: "north", operation: "read", input: '{"issue":"ENG-1"}' }));
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({ count: 12 });
    query.mockResolvedValueOnce(projects);
    action.mockResolvedValueOnce({ error: "Resource not granted" });
    await expect(connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read"], { from: "user" })).rejects.toThrow("not granted");
    const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await expect(connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read", "--input", '[7]'], { from: "user" })).rejects.toThrow("exit");
    expect(String(stderr.mock.calls)).toContain("Pass a JSON object");
    exit.mockRestore(); stderr.mockRestore();
  } finally { log.mockRestore(); }
});

// Closest: the test above, which resolves a project and runs a read. This one takes an organization and only lists.
it("prints an organization's connections", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const rows = [{ connectionId: "account_1", health: "expired" }];
  query.mockResolvedValueOnce({ _id: "org_1" }).mockResolvedValueOnce(rows);
  await connectorsCommand.parseAsync(["overview", "--org", "acme"], { from: "user" });
  expect(query).toHaveBeenLastCalledWith(api.integrations.connectors.overview, { organizationId: "org_1" });
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual(rows);
  log.mockRestore();
});

// Closest: the first test, whose connection has reads that need no search and no check before they go on.
it("connects a service, then finds, turns on and runs its tools", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const projectId = "proj_web_1";
  const connectionId = "account_1";
  const gateways = [{ gatewayAccountId: "gw_1", name: "Production" }];
  const run = async (...args: string[]) => {
    await connectorsCommand.parseAsync([args[0], "--project", "WEB", ...args.slice(1)], { from: "user" });
    return JSON.parse(String(log.mock.calls.at(-1)?.[0]));
  };
  const project = () => query.mockReset().mockResolvedValueOnce([{ _id: projectId, alias: "WEB" }]);
  const settings = (value: object) => project().mockResolvedValueOnce(value);
  try {
    project();
    action.mockReset().mockResolvedValueOnce({ complete: true, services: [
      { slug: "notion", name: "Notion", category: "Files & documents", keywords: "notes", description: "", signIn: true },
      { slug: "slack", name: "Slack", category: "Communication", keywords: "", description: "", signIn: true },
    ] });
    expect(await run("services", "--query", "notes")).toEqual([{ service: "notion", name: "Notion", category: "Files & documents", signIn: true }]);

    settings({ gateways: [...gateways, { gatewayAccountId: "gw_2", name: "Staging" }] });
    await expect(run("connect", "--service", "notion")).rejects.toThrow("gw_1 (Production), gw_2 (Staging)");
    settings({ gateways });
    action.mockReset().mockResolvedValueOnce({ name: "Notion", readOnly: false }).mockResolvedValueOnce({ setupId: "s", url: "https://sign.in" });
    mutation.mockReset();
    const started = await run("connect", "--service", "notion");
    expect(started).toMatchObject({ url: "https://sign.in", next: expect.stringMatching(/^(?!.*development).*Connections preview on in that browser/), warnings: [expect.stringContaining("everything this Notion account can"), expect.stringContaining("can also change data")] });
    expect(mutation).not.toHaveBeenCalled();
    settings({ gateways });
    action.mockReset().mockResolvedValueOnce({ name: "Hacker News", readOnly: true }).mockResolvedValueOnce({ setupId: "s", url: null });
    mutation.mockResolvedValueOnce(connectionId);
    expect(await run("connect", "--service", "hackernews")).toMatchObject({ connectionId });
    expect(mutation).toHaveBeenCalledExactlyOnceWith(api.integrations.setups.create, { projectId, setupId: "s", name: "Hacker News", resourceId: "account", operations: [] });

    const access = { accounts: [{ connectionId, operations: ["HN_USER"], writes: ["HN_USER"], access: { name: "Hacker News" } }] };
    settings(access);
    const listed = { version: "1", latest: "2", review: "1.abc", tools: [{ operation: "HN_USER", name: "User", description: "", effect: "read" }, { operation: "HN_ITEM", name: "Item", description: "" }] };
    action.mockReset().mockResolvedValueOnce(listed);
    expect(await run("tools", "--connection", connectionId, "--all")).toMatchObject({ review: "1.abc", tools: [{}, {}] });
    settings(access);
    action.mockResolvedValueOnce(listed);
    // `review` accepts the whole list, so a part of it comes without one.
    expect(await run("tools", "--connection", connectionId, "--all", "--query", "user")).toEqual({ version: "1", latest: "2", tools: [{ operation: "HN_USER", name: "User", description: "", effect: "read", on: true, needsApproval: true }] });
    project();
    action.mockResolvedValueOnce({ total: 1, tools: [{ operation: "HN_USER", description: "" }], input: '{"type":"object"}' });
    expect(await run("tools", "--connection", connectionId, "--operation", "HN_USER")).toMatchObject({ total: 1, input: { type: "object" } });
    // One that a project admin always allows, which only the web app can change, says that it doesn't ask.
    settings(access);
    action.mockResolvedValueOnce({ ...listed, tools: [{ operation: "HN_USER", effect: "destructive", always: true }, { operation: "HN_ITEM", effect: "write", always: false }] });
    expect(await run("tools", "--connection", connectionId, "--all")).toMatchObject({ tools: [{ always: true, needsApproval: false }, { always: false, needsApproval: true }] });
    settings(access);
    const on = ["access", "--connection", connectionId, "--capability", "agent", "--operation", "HN_ITEM", "--state", "on"];
    await expect(run(...on)).rejects.toThrow("--tools-version");
    settings(access);
    action.mockResolvedValueOnce(null);
    await run(...on, "--tools-version", "1");
    expect(action).toHaveBeenLastCalledWith(api.integrations.tools.allow, { projectId, connectionId, version: "1", operations: ["HN_ITEM"] });
    expect(mutation).toHaveBeenCalledTimes(1);
    // A preset names no tools. The server works them out from the list that was printed.
    const preset = ["access", "--connection", connectionId, "--capability", "agent", "--state", "read-only"];
    project();
    await expect(run(...preset)).rejects.toThrow("--review");
    project();
    await expect(run(...preset, "--review", "1.abc", "--operation", "HN_ITEM")).rejects.toThrow("without --operation");
    project();
    await expect(run("access", "--connection", connectionId, "--capability", "native", "--state", "all", "--review", "1.abc")).rejects.toThrow("--capability agent");
    for (const [state, name] of [["read-only", "readOnly"], ["all", "all"]]) {
      project();
      action.mockResolvedValueOnce(null);
      expect(await run(...preset.slice(0, -1), state, "--review", "1.abc")).toEqual({ projectId, connectionId, preset: name });
      expect(action).toHaveBeenLastCalledWith(api.integrations.tools.preset, { projectId, connectionId, preset: name, review: "1.abc" });
    }
    expect(mutation).toHaveBeenCalledTimes(1);
    // Native viewing isn't agent access, so it never goes to the tool switches.
    settings(access);
    const asked = action.mock.calls.length;
    await run("access", "--connection", connectionId, "--capability", "native", "--operation", "HN_ITEM", "--state", "on");
    expect(action).toHaveBeenCalledTimes(asked);
    expect(mutation).toHaveBeenLastCalledWith(api.integrations.connectors.setAccess, expect.objectContaining({ capability: "native", enabled: true }));
    project();
    action.mockResolvedValueOnce({ latest: "2" });
    await run("update-tools", "--connection", connectionId, "--accept", "2.abc");
    expect(action).toHaveBeenLastCalledWith(api.integrations.tools.update, { projectId, connectionId, accept: "2.abc" });
    project();
    action.mockResolvedValueOnce({ result: '{"karma":1}', note: null });
    expect(await run("run", "--connection", connectionId, "--resource", "account", "--operation", "HN_USER", "--input", '{"id":7}')).toEqual({ result: { karma: 1 }, note: null });
    // Indenting could make it several times longer than the limit.
    expect(log.mock.calls.at(-1)?.[0]).toBe('{"result":{"karma":1},"note":null}');
    project();
    action.mockResolvedValueOnce({ result: '{"kar', note: "Cut" });
    expect(await run("run", "--connection", connectionId, "--resource", "account", "--operation", "HN_USER")).toEqual({ result: '{"kar', note: "Cut" });

    // Write access is asked for by name, and the warning says what it can do.
    settings({ gateways });
    action.mockReset().mockResolvedValueOnce({ name: "Typeform", readOnly: true, limited: true }).mockResolvedValueOnce({ setupId: "s", url: "https://sign.in" });
    expect(await run("connect", "--service", "typeform", "--write")).toMatchObject({ warnings: [expect.anything(), expect.stringContaining("This sign-in can also change data")] });
    expect(action).toHaveBeenLastCalledWith(api.integrations.setups.begin, expect.objectContaining({ service: "typeform", write: true }));
    // The service adds access to every sign-in, and nothing on this connection can use it.
    settings({ gateways });
    action.mockReset().mockResolvedValueOnce({ name: "HubSpot", readOnly: false, limited: true, scopes: ["crm.read"] }).mockResolvedValueOnce({ setupId: "s", url: "https://sign.in" });
    expect(await run("connect", "--service", "hubspot")).toMatchObject({ warnings: [expect.anything(), expect.stringContaining("This connection still only reads")] });
    expect(action).toHaveBeenLastCalledWith(api.integrations.setups.begin, expect.objectContaining({ service: "hubspot", shown: { readOnly: false, scopes: ["crm.read"] } }));
  } finally {
    log.mockRestore();
  }
});

// Closest: the test above, whose runs name an operation. An approved change names only its approval, and nothing here can approve one.
it("prints an approval request, then runs the approved change by its ID alone", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
  const run = (...args: string[]) => {
    query.mockReset().mockResolvedValueOnce([{ _id: "proj_web_1", alias: "WEB" }]);
    return connectorsCommand.commands.find((item) => item.name() === "run")!.parseAsync(["--project", "WEB", ...args], { from: "user" });
  };
  try {
    await expect(run("--connection", "account_1")).rejects.toThrow("exit");
    expect(String(stderr.mock.calls)).toContain("missing --resource, --operation");
    const waiting = { connectionId: "account_1", resourceId: "account", approval: { approvalId: "appr_1", status: "pending", url: "https://app.test/approvals/appr_1", next: "End your turn" } };
    action.mockReset().mockResolvedValueOnce(waiting);
    await run("--connection", "account_1", "--resource", "account", "--operation", "NOTION_CREATE_PAGE", "--input", "{}");
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual(waiting);
    await expect(run("--approval", "appr_1", "--input", '{"title":"Other"}')).rejects.toThrow("exit");
    expect(action).toHaveBeenCalledTimes(1);
    action.mockResolvedValueOnce({ result: '{"id":1}', note: null });
    await run("--approval", "appr_1");
    expect(action).toHaveBeenLastCalledWith(api.integrations.approvals.run, { projectId: "proj_web_1", approvalId: "appr_1" });
    expect(connectorsCommand.commands.map((item) => item.name()).join()).not.toMatch(/approv|decide/);
  } finally {
    log.mockRestore();
  }
});

// Closest: the tools test above. Events belong to every connection at once, and their names are what `automations create --on` takes.
it("lists what can start an automation, and one event with the values its settings can have", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const setting = { name: "team_id", label: "Team", description: "", required: true, kind: "text", options: [], default: null, listed: true };
  const field = (path: string, label: string, kind: string, options: string[] = []) => ({ path, label, kind, options, listed: false });
  const fields = [field("id", "ID", "id"), field("labels", "Labels", "list"), field("size", "Size", "choice", ["Big"])];
  const events = [{ slug: "ISSUE", name: "Issue created", description: "Fires.", version: "7", timer: true, settings: [setting], fields }, { slug: "X", name: "Issue updated", description: "", version: "7", timer: true, settings: [], fields: [] }];
  const row = { connectionId: "conn_1", name: "Acme", provider: "linear", service: "Linear", outsiders: false, events };
  query.mockResolvedValue([{ _id: "proj_web_1", alias: "WEB" }]);
  action.mockResolvedValueOnce([row, { ...row, connectionId: "conn_2", name: "Broken", events: null }]);
  const run = (...args: string[]) => connectorsCommand.parseAsync(["events", "--project", "WEB", ...args], { from: "user" });
  const printed = () => JSON.parse(String(log.mock.calls.at(-1)?.[0]));
  try {
    await run("--query", "created");
    expect(printed()).toEqual([
      { connectionId: "conn_1", connection: "Acme", service: "Linear", outsideText: false, events: [{ event: "issue-created", name: "Issue created" }] },
      { connectionId: "conn_2", connection: "Broken", service: "Linear", outsideText: false, events: null },
    ]);
    action.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ id: "t1", name: "Engineering" }]);
    await run("--connection", "linear", "--event", "issue-created");
    expect(action).toHaveBeenLastCalledWith(api.integrations.events.choices, { projectId: "proj_web_1", connectionId: "conn_1", setting: "team_id" });
    // What another tool lists is read for one setting at a time, because a service can have many.
    const lists = [{ ...setting, name: "board_id", label: "Board", listed: false, listTool: { tool: "B", inputs: [{ name: "limit", value: 100 }] } }, { ...setting, name: "list_id", label: "List", listed: false, listTool: { tool: "L", inputs: [{ name: "idBoard", setting: "board_id" }] } }, { ...setting, name: "note", label: "Note", listed: false }];
    const moved = { ...row, events: [{ ...events[0], slug: "MOVED", name: "Card moved", settings: lists }] };
    action.mockReset().mockResolvedValueOnce([moved]);
    await run("--connection", "linear", "--event", "card-moved");
    expect(action).toHaveBeenCalledTimes(1);
    expect(printed().settings.map(({ name, valuesWith }: { name: string; valuesWith?: string }) => [name, valuesWith])).toEqual([["board_id", "--values board_id"], ["list_id", "--values list_id --set board_id=<value>"], ["note", undefined]]);
    action.mockResolvedValueOnce([moved]).mockResolvedValueOnce([{ id: "b1", name: "Roadmap" }]).mockResolvedValueOnce([{ id: "l1", name: "Doing" }]);
    await run("--connection", "linear", "--event", "card-moved", "--values", "list", "--set", "board=roadmap");
    expect(action).toHaveBeenLastCalledWith(api.integrations.events.choices, { projectId: "proj_web_1", connectionId: "conn_1", event: "MOVED", setting: "list_id", settings: { board_id: "b1" } });
    expect(printed()).toEqual([{ id: "l1", name: "Doing" }]);
    const failing = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    for (const [args, message] of [[["--values", "list"], "List depends on Board. Pass --set board_id=<value>."], [["--values", "note"], "Nothing lists what Note can be."]] as const) {
      action.mockResolvedValueOnce([moved]);
      await expect(run("--connection", "linear", "--event", "card-moved", ...args)).rejects.toThrow(message);
    }
    failing.mockRestore();
    action.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ id: "t1", name: "Engineering" }]);
    await run("--connection", "linear", "--event", "issue-created");
    // What nobody compares isn't there.
    expect(printed().fields).toEqual([{ field: "labels", label: "Labels", where: "= +" }, { field: "size", label: "Size", where: "=", options: ["Big"] }]);
    expect(printed()).toMatchObject({ event: "issue-created", connection: "Acme", checkedOnTimer: true, settings: [{ name: "team_id", label: "Team", required: true, values: [{ id: "t1", name: "Engineering" }] }] });
  } finally {
    log.mockRestore();
  }
});
