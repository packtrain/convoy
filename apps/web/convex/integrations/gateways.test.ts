// New file: connectors.test.ts covers connections that hold their own credential. These need an organization's
// gateway account, projects enabled on it and a sign-in, which its fixture has no notion of.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestContext } from "../../convex-testing";
import { composioFixture } from "@convoy/integrations";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { errors } from "./errors";

const { catalog, connectors, gateways, setups, tools } = api.integrations;
const first = btoa("a".repeat(32));
const second = btoa("b".repeat(32));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("CONVEX_CLOUD_URL", "https://fixture.convex.cloud");
  vi.stubEnv("REFERENCE_CONNECTOR_URL", "https://fixture.convex.cloud");
  vi.stubEnv("CONNECTOR_ENV", "test");
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ first }));
  // The live client over the fixture's answers, so accounts stay in one mode when a test swaps an answer.
  vi.stubEnv("COMPOSIO_MODE", "live");
  vi.stubGlobal("fetch", composioFixture);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.test");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture() {
  const context = createTestContext();
  const setup = await context.setupProject();
  const { asUser, org, user, t } = setup;
  const other = await context.project(org._id, user._id, { alias: "OTHER" });
  const gatewayAccountId = await asUser.action(gateways.add, { organizationId: org._id, name: "Production", gatewayKey: "demo_acme_1234" });
  const enable = (...ids: Id<"projects">[]) => asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId, enable: ids });
  /** What an admin sees before confirming, as settings and the CLI ask for it. */
  async function reviewed(...ids: Id<"projects">[]) {
    const stops = await Promise.all(ids.map((projectId) => asUser.query(gateways.impact, { organizationId: org._id, gatewayAccountId, projectId })));
    return stops.flatMap((item) => item.connections.map((row) => row.connectionId));
  }
  const disable = async (...ids: Id<"projects">[]) =>
    asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId, disable: ids, reviewed: await reviewed(...ids) });

  async function signIn(projectId: Id<"projects">, service = "linear", through = gatewayAccountId) {
    const { url } = await asUser.action(setups.begin, { projectId, service, gatewayAccountId: through });
    const query = new URL(url!).searchParams;
    expect(query.get("service")).toBe(service);
    return { projectId, service, setupId: query.get("setup") as Id<"connectorSetups">, state: query.get("state")! };
  }
  /** Connects one resource and turns on `get_issue` alone. Returns the read. */
  async function connect(projectId: Id<"projects">, name: string, resourceId = "team_eng", through = gatewayAccountId) {
    const [service, issue] = { team_eng: ["linear", "ENG-7"], team_des: ["linear", "DES-7"], 101: ["sentry", "WEB-7"] }[resourceId] as ["linear" | "sentry", string];
    const operation = `${service}.get_issue`;
    const started = await signIn(projectId, service, through);
    await asUser.action(setups.complete, started);
    const connectionId = await asUser.mutation(setups.create, { projectId, setupId: started.setupId, name, resourceId, operations: [operation] });
    return { projectId, connectionId, resourceId, operation, input: JSON.stringify({ issue }) };
  }
  const outcomes = async () => (await t.run((ctx) => ctx.db.query("connectorAudit").collect())).filter((row) => row.operation === "linear.get_issue").map((row) => row.outcome);
  return { ...setup, context, other, gatewayAccountId, enable, disable, reviewed, signIn, connect, outcomes };
}

/** Answers the next gateway calls with `answer` instead of the fixture. */
function upstream(answer: () => Response | Promise<Response>) {
  const request = vi.fn<(url: string, init?: RequestInit) => Response | Promise<Response>>(() => answer());
  vi.stubGlobal("fetch", request);
  return request;
}

test("an organization admin manages accounts; nobody else sees or changes one", async () => {
  const { context, asUser, org, project, user, gatewayAccountId, t } = await fixture();
  const organizationId = org._id;
  const listed = await asUser.query(gateways.list, { organizationId });
  expect(listed).toMatchObject({ available: true, accounts: [{ name: "Production", identity: "pr_acme", keyHint: "1234", health: "connected" }] });
  expect(listed.accounts[0].projects.map((item) => item.enabled)).toEqual([false, false]);
  const stored = await t.run((ctx) => ctx.db.query("gatewayAccounts").collect());
  expect(JSON.stringify([listed, stored])).not.toContain("demo_acme");

  const add = { organizationId, name: "Staging", gatewayKey: "demo_beta_1" };
  await expect(asUser.action(gateways.add, { ...add, name: " production " })).rejects.toThrow(errors.duplicate);
  await expect(asUser.action(gateways.add, { ...add, gatewayKey: "demo_acme_9" })).rejects.toThrow(errors.gatewayTwice);
  await expect(asUser.action(gateways.add, { ...add, gatewayKey: "ck_consumer" })).rejects.toThrow("ck_");
  await expect(asUser.action(gateways.add, { ...add, gatewayKey: "wrong" })).rejects.toThrow(errors.gatewayKey);
  upstream(() => Response.json({ key: "another/layout.txt" }));
  await expect(asUser.action(gateways.add, add)).rejects.toThrow(errors.gatewayProject);
  // Composio accepted the key, but not Convoy's way of asking about it.
  upstream(() => new Response("{}", { status: 400 }));
  await expect(asUser.action(gateways.add, add)).rejects.toThrow(errors.gatewayProject);
  vi.stubGlobal("fetch", composioFixture);
  await asUser.action(gateways.add, add);

  const member = await context.user();
  await context.orgMember(organizationId, member._id, "member");
  await context.projectMember(project._id, member._id, "project-admin");
  const outsider = await context.setupProject();
  const scoped = await asUser.mutation(api.apiKeys.core.create, { name: "Scoped", expiresAt: Date.now() + 86400000, scope: { organizationId, projectIds: [project._id] } });
  const target = { organizationId, gatewayAccountId };
  for (const [caller, apiKey] of [[context.asUser(member)], [outsider.asUser], [t, scoped.key]] as const) {
    await expect(caller.query(gateways.list, { organizationId, apiKey })).rejects.toThrow();
    await expect(caller.action(gateways.add, { ...add, name: "Mine", apiKey })).rejects.toThrow();
    for (const attempt of [
      caller.mutation(gateways.update, { ...target, enable: [project._id], apiKey }),
      caller.mutation(gateways.disconnect, { ...target, apiKey }),
      caller.query(gateways.impact, { ...target, projectId: project._id, apiKey }),
      caller.action(gateways.rotate, { ...target, gatewayKey: "demo_acme_2", apiKey }),
    ])
      await expect(attempt).rejects.toThrow(errors.gatewayUnavailable);
  }
  // An admin of both organizations still has to name the one that owns the account and its projects.
  await context.orgMember(outsider.org._id, user._id, "admin");
  await expect(asUser.mutation(gateways.disconnect, { ...target, organizationId: outsider.org._id })).rejects.toThrow(errors.gatewayUnavailable);
  await expect(asUser.mutation(gateways.update, { ...target, enable: [outsider.project._id] })).rejects.toThrow(errors.gatewayProjects);

  await t.run(async (ctx) => {
    const membership = await ctx.db.query("organizationMembers").filter((q) => q.eq(q.field("userId"), user._id)).first();
    await ctx.db.patch("organizationMembers", membership!._id, { role: "member" });
  });
  await expect(asUser.mutation(gateways.update, { ...target, enable: [project._id] })).rejects.toThrow(errors.gatewayUnavailable);
});

test("a sign-in belongs to one admin, needs its secret and connects one verified team", async () => {
  const { context, asUser, org, project, other, enable, signIn, gatewayAccountId, t } = await fixture();
  const projectId = project._id;
  expect((await asUser.query(connectors.settings, { projectId })).gateways).toEqual([]);
  await expect(signIn(projectId)).rejects.toThrow(errors.gatewayUnavailable);
  await enable(projectId);
  expect((await asUser.query(connectors.settings, { projectId })).gateways).toEqual([{ gatewayAccountId, name: "Production" }]);
  expect((await asUser.query(connectors.settings, { projectId: other._id })).gateways).toEqual([]);

  const { url } = await asUser.action(setups.begin, { projectId, service: "linear", gatewayAccountId });
  expect(new URL(url!).searchParams.get("gateway")).toBe(gatewayAccountId);
  const started = await signIn(projectId);
  const { setupId, state } = started;
  await expect(asUser.mutation(setups.create, { projectId, setupId, name: "Early", resourceId: "team_eng", operations: [] })).rejects.toThrow(errors.setup);
  await expect(asUser.action(setups.complete, { ...started, state: "guess" })).rejects.toThrow(errors.setup);
  const colleague = await context.user();
  await context.orgMember(org._id, colleague._id, "admin");
  await context.projectMember(projectId, colleague._id, "project-admin");
  await expect(context.asUser(colleague).action(setups.complete, started)).rejects.toThrow(errors.setup);
  // The panel in the return address has to be the service that was signed in to.
  await expect(asUser.action(setups.complete, { ...started, service: "sentry" })).rejects.toThrow(errors.setup);

  const done = await asUser.action(setups.complete, started);
  expect(done).toMatchObject({ gateway: { gatewayAccountId }, workspace: { identity: { name: "acme workspace" } } });
  expect(done.workspace?.resources.map((team) => team.name)).toEqual(["Engineering", "Design"]);
  const create = { projectId, setupId, name: "Engineering", resourceId: "team_eng", operations: [] };
  // The return address names the project by an alias that another project may have taken since.
  await expect(asUser.action(setups.complete, { projectId: other._id, service: "linear", setupId, state })).rejects.toThrow(errors.setup);
  await expect(asUser.mutation(setups.create, { ...create, projectId: other._id })).rejects.toThrow(errors.setup);
  await expect(asUser.mutation(setups.create, { ...create, resourceId: "team_forged" })).rejects.toThrow(errors.resources);
  for (const operation of ["linear.create_issue", "sentry.get_issue", "toString"])
    await expect(asUser.mutation(setups.create, { ...create, operations: [operation] })).rejects.toThrow(errors.unknown);
  await asUser.mutation(setups.create, create);
  await expect(asUser.mutation(setups.create, { ...create, name: "Again" })).rejects.toThrow(errors.setup);

  const [row] = (await asUser.query(connectors.settings, { projectId })).accounts;
  expect(row).toMatchObject({ health: "connected", agent: false, native: null, identity: "acme workspace", resourceNames: ["Engineering"], route: { name: "Production" } });
  expect(await asUser.query(connectors.list, { projectId })).toEqual([]);

  // A project that is full says so before anyone signs in.
  const { _id, _creationTime, ...copy } = (await t.run((ctx) => ctx.db.query("connectorConnections").first()))!;
  const extra = await t.run((ctx) => Promise.all(Array.from({ length: 19 }, (_, index) => ctx.db.insert("connectorConnections", { ...copy, name: `Extra ${index}` }))));
  await expect(signIn(projectId)).rejects.toThrow(errors.limit);
  await t.run(async (ctx) => {
    for (const id of extra) await ctx.db.delete("connectorConnections", id);
  });

  const abandoned = await signIn(projectId);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  await expect(asUser.action(setups.complete, abandoned)).rejects.toThrow(errors.setup);
  expect(await t.run((ctx) => ctx.db.query("connectorSetups").collect())).toEqual([]);
});

test("a sign-in that is unfinished, too broad or refused stores nothing", async () => {
  const { asUser, org, project, enable, signIn, gatewayAccountId, t } = await fixture();
  await enable(project._id);
  const started = await signIn(project._id);
  upstream(() => Response.json({ status: "INITIATED", toolkit: { slug: "linear" } }));
  expect(await asUser.action(setups.complete, started)).toMatchObject({ gateway: { gatewayAccountId, name: "Production" }, workspace: null });
  upstream(() => Response.json({ status: "ACTIVE", toolkit: { slug: "linear" } }));
  await expect(asUser.action(setups.complete, started)).rejects.toThrow(errors.scope);
  expect(await t.run((ctx) => ctx.db.get("connectorSetups", started.setupId))).not.toHaveProperty("workspace");
  upstream(() => new Response("{}", { status: 401 }));
  await expect(asUser.action(setups.complete, started)).rejects.toThrow(errors.expired);
  const health = async () => (await asUser.query(gateways.list, { organizationId: org._id })).accounts[0].health;
  expect(await health()).toBe("expired");
  vi.stubGlobal("fetch", composioFixture);
  await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" });
  upstream(() => new Response("{}", { status: 401 }));
  await expect(signIn(project._id)).rejects.toThrow(errors.expired);
  expect(await health()).toBe("expired");
});

test("two projects read through one account at once, each only its own connection and team", async () => {
  const { context, asUser, project, other, enable, connect, outcomes, org, t } = await fixture();
  await enable(project._id, other._id);
  const alpha = await connect(project._id, "Engineering");
  const design = await connect(project._id, "Design", "team_des");
  const beta = await connect(other._id, "Engineering");
  const member = await context.user();
  await context.orgMember(org._id, member._id, "member");
  await context.projectMember(project._id, member._id, "member");
  const { key } = await context.asUser(member).mutation(api.apiKeys.core.create, { name: "Agent", expiresAt: Date.now() + 86400000 });

  const reads = await Promise.all([alpha, design, beta].map((read) => asUser.action(connectors.execute, read)));
  expect(reads).toMatchObject([{ issue: { id: "ENG-7" } }, { issue: { id: "DES-7" } }, { issue: { id: "ENG-7" } }]);
  const listed = (await context.mcpCall(key, "list_connectors", { projectId: project._id })) as Record<string, unknown>[];
  expect(listed).toMatchObject([{ identity: "acme workspace", resourceNames: ["Engineering"], usage: expect.stringContaining("ENG-123") }, { name: "Design" }]);
  expect(JSON.stringify(listed)).not.toMatch(/composio|Production|ca_acme|convoy:/i);
  expect(await context.mcpCall(key, "run_connector", { ...alpha, input: { issue: "ENG-7" } })).toMatchObject({ issue: { title: "Engineering fixture issue" } });

  await expect(asUser.action(connectors.execute, { ...alpha, projectId: other._id })).rejects.toThrow(errors.unavailable);
  await expect(context.asUser(member).action(connectors.execute, beta)).rejects.toThrow();
  for (const [change, error] of [
    [{ resourceId: "team_des" }, errors.denied],
    [{ input: JSON.stringify({ issue: "DES-7" }) }, "No such issue in this team"],
    [{ input: JSON.stringify({ issue: "NOPE-7" }) }, "No such issue in this team"],
    [{ input: JSON.stringify({ issue: "mutation { x }" }) }, "ENG-123"],
    [{ operation: "linear.create_issue" }, errors.unknown],
  ] as const)
    expect(await asUser.action(connectors.execute, { ...alpha, ...change })).toEqual({ error: expect.stringContaining(error) });
  // A published CLI still calls the mutation, which can't reach a gateway.
  const { projectId, connectionId, resourceId, operation } = alpha;
  expect(await asUser.mutation(connectors.run, { projectId, connectionId, resourceId, operation })).toEqual({ error: errors.update });
  expect((await t.run((ctx) => ctx.db.query("connectorAudit").collect())).at(-1)).toMatchObject({ connectionId, operation: "read", outcome: "denied" });
  expect((await outcomes()).filter((outcome) => outcome === "success")).toHaveLength(4);
});

test("revoking a project blocks only its connections, and access can come back", async () => {
  const { context, asUser, org, user, project, other, enable, disable, signIn, connect, gatewayAccountId, t } = await fixture();
  await enable(project._id, other._id);
  const alpha = await connect(project._id, "Alpha");
  const beta = await connect(other._id, "Beta");
  const late = await signIn(project._id);
  const verified = await signIn(project._id);
  await asUser.action(setups.complete, verified);
  const profile = await context.cliProfile(user._id, project._id);
  for (const [name, paused, id] of [["Digest", false, alpha.connectionId], ["Backfill", true, alpha.connectionId], ["Unrelated", false, "none"]] as const) {
    const composer = { prompt: { displayContent: `Read with connection ${id}` }, profileId: profile._id, pathId: "path-1" };
    const actions = [{ kind: "start_thread" as const, composer, background: true }];
    const trigger = { kind: "task.created" as const, conditions: [] };
    await t.run((ctx) => ctx.db.insert("automations", { projectId: project._id, name, paused, actingUserId: user._id, runAs: "member", trigger, actions }));
  }
  const impact = await asUser.query(gateways.impact, { organizationId: org._id, gatewayAccountId, projectId: project._id });
  expect(impact.connections.map((row) => row.name)).toEqual(["Alpha"]);
  expect(impact.automations.map(({ name, paused }) => [name, paused])).toEqual([["Digest", false], ["Backfill", true]]);

  await disable(project._id);
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.blocked });
  expect(await asUser.action(connectors.execute, beta)).toHaveProperty("issue");
  const { accounts, gateways: offered } = await asUser.query(connectors.settings, { projectId: project._id });
  expect([offered, accounts[0].health, accounts[0].route?.name]).toEqual([[], "blocked", "Production"]);
  expect(await asUser.query(connectors.list, { projectId: project._id })).toEqual([]);
  // Access can shrink while blocked, never grow.
  const access = { projectId: project._id, connectionId: alpha.connectionId, capability: "agent" as const };
  await asUser.mutation(connectors.setAccess, { ...access, enabled: false });
  const turnOn = { ...access, operations: ["linear.get_issue"], enabled: true };
  await expect(asUser.mutation(connectors.setAccess, turnOn)).rejects.toThrow(errors.blocked);
  // Access is checked again on the sign-in's return and on save.
  await expect(asUser.action(setups.complete, late)).rejects.toThrow(errors.gatewayUnavailable);
  const save = { projectId: project._id, setupId: verified.setupId, name: "Late", resourceId: "team_eng", operations: [] };
  await expect(asUser.mutation(setups.create, save)).rejects.toThrow(errors.gatewayUnavailable);

  await enable(project._id);
  await asUser.mutation(connectors.setAccess, turnOn);
  expect(await asUser.action(connectors.execute, alpha)).toHaveProperty("issue");
  const teams = { projectId: project._id, connectionId: alpha.connectionId, expectedResources: ["team_eng"] };
  await expect(asUser.mutation(connectors.edit, { ...teams, resources: ["team_eng", "team_des"] })).rejects.toThrow(errors.resources);
  // A form opened before the revocation sends only its own toggles, so it can't bring the project back.
  await disable(project._id);
  await asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId, name: "Renamed" });
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.blocked });
});

test("a key replacement keeps the account, and a disconnect blocks every project for good", async () => {
  const { asUser, org, project, other, enable, reviewed, connect, gatewayAccountId, t } = await fixture();
  await enable(project._id, other._id);
  const alpha = await connect(project._id, "Alpha");
  const beta = await connect(other._id, "Beta");
  await expect(asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_beta_1", name: "Taken over", disable: [project._id] })).rejects.toThrow(errors.gatewayOther);
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts[0]).toMatchObject({ name: "Production", projects: [{ enabled: true }, { enabled: true }] });
  await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_5678", name: "Main", disable: [other._id], reviewed: [beta.connectionId] });
  expect(await asUser.action(connectors.execute, beta)).toEqual({ error: errors.blocked });
  await enable(other._id);
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts).toMatchObject([{ gatewayAccountId, name: "Main", keyHint: "5678" }]);
  expect(await asUser.action(connectors.execute, alpha)).toHaveProperty("issue");
  // A new deployment key rewraps the stored one on its next use.
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second, first }));
  expect(await asUser.action(connectors.execute, alpha)).toHaveProperty("issue");
  expect((await t.run((ctx) => ctx.db.get("gatewayAccounts", gatewayAccountId)))?.sealed?.keyId).toBe("second");

  const seen = await reviewed(project._id);
  await expect(asUser.mutation(gateways.disconnect, { organizationId: org._id, gatewayAccountId, reviewed: seen })).rejects.toThrow(errors.gatewayStale);
  await asUser.mutation(gateways.disconnect, { organizationId: org._id, gatewayAccountId, reviewed: [...seen, ...(await reviewed(other._id))] });
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts).toEqual([]);
  for (const read of [alpha, beta]) expect(await asUser.action(connectors.execute, read)).toEqual({ error: errors.blocked });
  await asUser.action(gateways.add, { organizationId: org._id, name: "Production", gatewayKey: "demo_acme_5678" });
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.blocked });
  expect((await asUser.query(connectors.settings, { projectId: project._id })).accounts[0]).toMatchObject({ health: "disconnected", route: { name: "Main" } });
  const audit = await t.run((ctx) => ctx.db.query("gatewayAudit").collect());
  expect(audit.map((row) => row.operation)).toEqual(["add", "update", "rotate", "update", "disconnect", "add"]);
});

// Closest: the replacement test above; here a connection appears while the gateway checks the new key.
test("a connection made after the preview stops the whole save", async () => {
  const { asUser, org, project, enable, signIn, gatewayAccountId } = await fixture();
  await enable(project._id);
  const started = await signIn(project._id);
  const { projectId, setupId } = started;
  await asUser.action(setups.complete, started);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    vi.stubGlobal("fetch", composioFixture);
    await asUser.mutation(setups.create, { projectId, setupId, name: "Late", resourceId: "team_eng", operations: ["linear.get_issue"] });
    return composioFixture(url, init);
  });
  const change = { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_5678", disable: [projectId] };
  await expect(asUser.action(gateways.rotate, { ...change, reviewed: [] })).rejects.toThrow(errors.gatewayStale);
  const [account] = (await asUser.query(gateways.list, { organizationId: org._id })).accounts;
  expect(account).toMatchObject({ keyHint: "1234", projects: [{ enabled: true, connections: 1 }, {}] });
});

// Closest: the test below, which turns calls off; here the stored key's encryption key comes and goes.
test("an account's health follows the encryption key it was stored with", async () => {
  const { asUser, org, project, enable, connect, gatewayAccountId } = await fixture();
  await enable(project._id);
  const alpha = await connect(project._id, "Alpha");
  const list = () => asUser.query(gateways.list, { organizationId: org._id });
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second: "broken", first }));
  expect(await list()).toMatchObject({ available: false, accounts: [{ health: "connected" }] });
  expect(await asUser.action(connectors.execute, alpha)).toHaveProperty("issue");
  // A key Convoy can't store never leaves it.
  const request = upstream(() => Response.json({}));
  const organizationId = org._id;
  await expect(asUser.action(gateways.rotate, { organizationId, gatewayAccountId, gatewayKey: "demo_acme_2" })).rejects.toThrow(errors.gatewayEncryption);
  await expect(asUser.action(gateways.add, { organizationId, name: "New", gatewayKey: "demo_new_1" })).rejects.toThrow(errors.gatewayEncryption);
  expect(request).not.toHaveBeenCalled();
  vi.stubGlobal("fetch", composioFixture);
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second }));
  expect(await list()).toMatchObject({ available: true, accounts: [{ health: "expired" }] });
  expect(await asUser.query(connectors.list, { projectId: project._id })).toEqual([]);
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.expired });
  await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" });
  expect(await asUser.action(connectors.execute, alpha)).toHaveProperty("issue");
});

test("disconnecting one service revokes only its own authorization", async () => {
  const { asUser, project, enable, connect, t } = await fixture();
  await enable(project._id);
  const alpha = await connect(project._id, "Alpha");
  const beta = await connect(project._id, "Beta");
  const accountId = (await t.run((ctx) => ctx.db.get("connectorConnections", alpha.connectionId)))!.route!.accountId;
  await expect(asUser.mutation(connectors.rotate, { projectId: project._id, connectionId: alpha.connectionId })).rejects.toThrow(errors.gatewayRotate);
  await asUser.mutation(connectors.disconnect, { projectId: project._id, connectionId: alpha.connectionId });
  const request = upstream(() => Response.json({}));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(request.mock.calls).toHaveLength(1);
  expect(request.mock.calls[0]).toEqual([expect.stringContaining(`${accountId}?revoke_on_delete=true`), expect.objectContaining({ method: "DELETE" })]);
  vi.stubGlobal("fetch", composioFixture);
  expect(await asUser.action(connectors.execute, beta)).toHaveProperty("issue");
});

test("nothing is dispatched until an operator turns calls on", async () => {
  const { asUser, project, enable, connect, org, gatewayAccountId, t } = await fixture();
  await enable(project._id);
  const alpha = await connect(project._id, "Alpha");
  const request = upstream(() => Response.json({}));
  for (const mode of [undefined, "", "paid"]) {
    vi.stubEnv("COMPOSIO_MODE", mode);
    expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.gatewayOff });
    await expect(asUser.action(gateways.add, { organizationId: org._id, name: "B", gatewayKey: "ak_1" })).rejects.toThrow(errors.gatewayOff);
    await expect(asUser.action(setups.begin, { projectId: project._id, service: "linear", gatewayAccountId })).rejects.toThrow(errors.gatewayUnavailable);
    expect(await asUser.query(connectors.settings, { projectId: project._id })).toMatchObject({ gateways: null, accounts: [{ health: "off" }] });
  }
  // Fixture mode never touches an account added with live calls, not even to revoke; nor the other way around.
  vi.stubEnv("COMPOSIO_MODE", "fixture");
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts[0].health).toBe("addedInLive");
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.addedInLive });
  await expect(asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" })).rejects.toThrow(errors.addedInLive);
  const fake = await asUser.action(gateways.add, { organizationId: org._id, name: "Fake", gatewayKey: "demo_fake_1" });
  await asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId: fake, enable: [project._id] });
  const { url } = await asUser.action(setups.begin, { projectId: project._id, service: "linear", gatewayAccountId: fake });
  vi.stubEnv("COMPOSIO_MODE", "live");
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts[1].health).toBe("addedInTest");
  await asUser.mutation(setups.cancel, { setupId: new URL(url!).searchParams.get("setup") as Id<"connectorSetups"> });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.stubEnv("COMPOSIO_MODE", "fixture");
  // The mode a key was checked in is the one it is stored for.
  vi.stubEnv("COMPOSIO_MODE", "live");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    vi.stubEnv("COMPOSIO_MODE", "fixture");
    return composioFixture(url, init);
  });
  await expect(asUser.action(gateways.add, { organizationId: org._id, name: "Mixed", gatewayKey: "demo_mixed_1" })).rejects.toThrow(errors.gatewayOff);
  vi.stubEnv("COMPOSIO_MODE", "live");
  await expect(asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" })).rejects.toThrow(errors.gatewayOff);
  vi.stubGlobal("fetch", request);
  vi.stubEnv("CONNECTOR_ENV", "production");
  await expect(asUser.action(setups.begin, { projectId: project._id, service: "linear", gatewayAccountId: fake })).rejects.toThrow(errors.gatewayUnavailable);
  expect(request).not.toHaveBeenCalled();
});

test("an uncertain read stays uncertain, and access lost during a read withholds the result", async () => {
  const { asUser, org, project, enable, disable, connect, outcomes, gatewayAccountId } = await fixture();
  await enable(project._id);
  const alpha = await connect(project._id, "Alpha");
  const issue = { identifier: "ENG-7", title: "Secret", team: { id: "team_eng" } };
  const answer = () => Response.json({ successful: true, data: { data: { issue } } });

  const down = upstream(() => new Response("{}", { status: 503 }));
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.uncertain });
  expect(down).toHaveBeenCalledTimes(1);

  upstream(async () => {
    await disable(project._id);
    return answer();
  });
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.denied });
  await enable(project._id);

  upstream(() => new Response("{}", { status: 401 }));
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.expired });
  const refused = upstream(answer);
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.expired });
  expect(refused).not.toHaveBeenCalled();
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts[0].health).toBe("expired");
  expect(await outcomes()).toEqual(["uncertain", "denied", "credential", "credential"]);

  vi.stubGlobal("fetch", composioFixture);
  await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" });
  // The old key fails late: the replacement stays in use.
  upstream(async () => {
    vi.stubGlobal("fetch", composioFixture);
    await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_3" });
    return new Response("{}", { status: 401 });
  });
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.expired });
  expect(await asUser.action(connectors.execute, alpha)).toHaveProperty("issue");
});

// Closest: the uncertain read above, which follows the same three steps but stores nothing it read.
test("refreshing a connection's list keeps its grant, and saves nothing when the call fails or access ends", async () => {
  const { context, asUser, org, project, enable, disable, connect, gatewayAccountId, t } = await fixture();
  const projectId = project._id;
  await enable(projectId);
  const { connectionId } = await connect(projectId, "Alpha");
  const target = { projectId, connectionId };
  const refresh = () => asUser.action(connectors.refresh, target);
  const stored = () => t.run((ctx) => ctx.db.get("connectorConnections", connectionId));
  const answer = (teams: { id: string; name: string }[], organization = { id: "org_acme", name: "acme workspace" }) => () =>
    Response.json({ successful: true, data: { data: { organization, teams: { nodes: teams } } } });
  const granted = { name: "Alpha", resources: ["team_eng"], operations: ["linear.get_issue"] };

  // A new team, a renamed one and a renamed workspace, in one call.
  const teams = [{ id: "team_eng", name: "Platform" }, { id: "team_new", name: "Growth" }];
  const renamed = { id: "org_acme", name: "Acme Inc" };
  const request = upstream(answer(teams, renamed));
  expect(await refresh()).toEqual({ identity: renamed, options: teams, missing: [] });
  expect(request).toHaveBeenCalledTimes(1);
  expect((await asUser.query(connectors.settings, { projectId })).accounts[0]).toMatchObject({ ...granted, identity: "Acme Inc", resourceNames: ["Platform"], options: teams });

  // The chosen team is gone: the grant stays, nothing else is picked, and it can be replaced.
  upstream(answer([teams[1]]));
  expect(await refresh()).toMatchObject({ options: [teams[1]], missing: ["team_eng"] });
  expect(await stored()).toMatchObject({ ...granted, options: [teams[1]] });
  // A full list proves nothing about a team that isn't in it, so the chosen one stays listed.
  upstream(answer(teams));
  await refresh();
  const full = Array.from({ length: 100 }, (_, index) => ({ id: `team_${index}`, name: `Team ${index}` }));
  upstream(answer(full));
  expect(await refresh()).toMatchObject({ options: [...full, teams[0]], missing: [] });

  // Refused or failed: one call, an error, and the same row.
  const before = await stored();
  for (const [respond, error] of [
    [answer(teams, { id: "org_other", name: "Other" }), errors.otherAccount],
    [() => new Response("{}", { status: 503 }), errors.gatewayUnreachable],
    [() => new Response("{}", { status: 400 }), errors.refused],
    [async () => (await disable(projectId), answer(teams)()), errors.changed],
  ] as const) {
    const failing = upstream(respond);
    await expect(refresh()).rejects.toThrow(error);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual(before);
  }
  const idle = upstream(answer(teams));
  await expect(refresh()).rejects.toThrow(errors.blocked);
  await enable(projectId);
  const member = await context.user();
  await context.orgMember(org._id, member._id, "member");
  const membership = await context.projectMember(projectId, member._id, "member");
  await expect(context.asUser(member).action(connectors.refresh, target)).rejects.toThrow();
  const outsider = await context.setupProject();
  await expect(outsider.asUser.action(connectors.refresh, { ...target, projectId: outsider.project._id })).rejects.toThrow(errors.unavailable);
  expect(idle).not.toHaveBeenCalled();

  // An admin who stops being one during the call, a replaced key and a disconnected connection save nothing either.
  await t.run((ctx) => ctx.db.patch("projectMembers", membership._id, { role: "project-admin" }));
  upstream(async () => {
    await t.run((ctx) => ctx.db.patch("projectMembers", membership._id, { role: "member" }));
    return answer(teams)();
  });
  await expect(context.asUser(member).action(connectors.refresh, target)).rejects.toThrow(errors.changed);
  upstream(async () => {
    vi.stubGlobal("fetch", composioFixture);
    await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" });
    return answer(teams)();
  });
  await expect(refresh()).rejects.toThrow(errors.changed);
  upstream(() => new Response("{}", { status: 401 }));
  await expect(refresh()).rejects.toThrow(errors.expired);
  expect((await asUser.query(connectors.settings, { projectId })).accounts[0].health).toBe("expired");
  expect(await stored()).toEqual(before);
  vi.stubGlobal("fetch", composioFixture);
  await asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_3" });
  upstream(async () => {
    await asUser.mutation(connectors.disconnect, target);
    return answer(teams)();
  });
  await expect(refresh()).rejects.toThrow(errors.changed);
  const audit = (await t.run((ctx) => ctx.db.query("connectorAudit").collect())).filter((row) => row.operation === "refresh:resources");
  expect(audit.map((row) => row.outcome)).toEqual(["success", "success", "success", "success", "denied", "uncertain", "provider", "denied", "denied", "denied", "credential", "denied"]);
  // Neither names nor the new list are in it.
  expect(JSON.stringify(audit)).not.toMatch(/Growth|Platform|Acme|team_/);
});

test("a deleted project takes its connections and their authorizations with it", async () => {
  const { asUser, project, other, enable, connect, gatewayAccountId, t } = await fixture();
  await enable(project._id, other._id);
  await connect(project._id, "Alpha");
  await asUser.mutation(api.projects.core.remove, { id: project._id });
  const request = upstream(() => Response.json({}));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((ctx) => ctx.db.query("connectorConnections").collect())).toEqual([]);
  expect((await t.run((ctx) => ctx.db.get("gatewayAccounts", gatewayAccountId)))?.projectIds).toEqual([other._id]);
  expect((await t.run((ctx) => ctx.db.query("gatewayAudit").collect())).at(-1)).toMatchObject({ operation: "update", removed: [project._id] });
  expect(request.mock.calls.filter(([url]) => String(url).includes("revoke_on_delete"))).toHaveLength(1);
});

// Closest: the two-projects test, whose connections all have one service and one read.
test("agents run only the reads an admin turned on, for each service", async () => {
  const { context, asUser, user, project, enable, connect, t } = await fixture();
  const projectId = project._id;
  await enable(projectId);
  const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "Agent", expiresAt: Date.now() + 86400000 });
  for (const [resourceId, name, first] of [["team_eng", "Linear", "ENG-1"], ["101", "Sentry", "WEB-1"]] as const) {
    const read = await connect(projectId, name, resourceId);
    const service = read.operation.split(".")[0];
    const list = { projectId, connectionId: read.connectionId, resourceId, operation: `${service}.list_issues` };
    expect(await asUser.action(connectors.execute, read)).toMatchObject({ issue: { id: JSON.parse(read.input).issue } });
    expect(await asUser.action(connectors.execute, list)).toEqual({ error: errors.readOff });
    const listed = async () => ((await context.mcpCall(key, "list_connectors", { projectId })) as { name: string; operations: string[]; usage: string }[]).find((row) => row.name === name);
    expect(await listed()).toMatchObject({ operations: [read.operation] });
    expect((await listed())?.usage).not.toContain("list_issues");

    const access = { projectId, connectionId: read.connectionId, capability: "agent" as const };
    // "On" has to say which read, so nobody grants one they weren't shown.
    await expect(asUser.mutation(connectors.setAccess, { ...access, enabled: true })).rejects.toThrow(errors.operation);
    await expect(asUser.mutation(connectors.setAccess, { ...access, operations: [], enabled: true })).rejects.toThrow(errors.operation);
    // One unknown name refuses the whole change.
    await expect(asUser.mutation(connectors.setAccess, { ...access, operations: [list.operation, `${service}.create_issue`], enabled: true })).rejects.toThrow(
      `This connection has: ${service}.get_issue, ${service}.list_issues`
    );
    expect(await listed()).toMatchObject({ operations: [read.operation] });
    await asUser.mutation(connectors.setAccess, { ...access, operations: [list.operation], enabled: true });
    expect(await listed()).toMatchObject({ operations: [read.operation, list.operation], usage: expect.stringContaining("No input") });
    expect(await context.mcpCall(key, "run_connector", list)).toMatchObject({ issues: [{ id: first }, {}] });
    expect(await asUser.action(connectors.execute, { ...list, input: JSON.stringify({ team: "all" }) })).toEqual({ error: "This operation takes no input" });
    await asUser.mutation(connectors.setAccess, { ...access, operations: [read.operation], enabled: false });
    expect(await asUser.action(connectors.execute, read)).toEqual({ error: errors.readOff });
    expect(await asUser.action(connectors.execute, list)).toHaveProperty("issues");
    await asUser.mutation(connectors.setAccess, { ...access, enabled: false });
    expect(await listed()).toBeUndefined();
    // Several at once, by name. One that is already on isn't stored twice.
    await asUser.mutation(connectors.setAccess, { ...access, operations: [list.operation], enabled: true });
    await asUser.mutation(connectors.setAccess, { ...access, operations: [read.operation, list.operation], enabled: true });
    expect((await listed())?.operations.toSorted()).toEqual([read.operation, list.operation]);
    await asUser.mutation(connectors.setAccess, { ...access, operations: [read.operation, list.operation], enabled: false });
    expect(await listed()).toBeUndefined();
    await asUser.mutation(connectors.setAccess, { ...access, operations: [read.operation], enabled: true });
  }
  // One service's connection never answers another's read, and a read turned off mid-call withholds the result.
  const [linear, sentry] = (await asUser.query(connectors.settings, { projectId })).accounts;
  expect([linear.identity, sentry.identity, sentry.resourceNames]).toEqual(["acme workspace", "acme organization", ["web"]]);
  const crossed = { projectId, connectionId: sentry.connectionId, resourceId: "101", operation: "linear.get_issue", input: JSON.stringify({ issue: "ENG-1" }) };
  expect(await asUser.action(connectors.execute, crossed)).toEqual({ error: errors.unknown });
  expect(await asUser.action(connectors.execute, { ...crossed, operation: "sentry.get_issue", input: JSON.stringify({ issue: "API-1" }) })).toEqual({ error: "No such issue in this project" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    await asUser.mutation(connectors.setAccess, { projectId, connectionId: sentry.connectionId, capability: "agent", enabled: false });
    return composioFixture(url, init);
  });
  expect(await asUser.action(connectors.execute, { ...crossed, operation: "sentry.get_issue", input: JSON.stringify({ issue: "WEB-1" }) })).toEqual({ error: errors.denied });
  const audit = (await t.run((ctx) => ctx.db.query("connectorAudit").collect())).filter((row) => row.connectionId === sentry.connectionId && row.userId === user._id);
  expect(audit.map((row) => row.operation)).toEqual(expect.arrayContaining(["enable:sentry.get_issue", "enable:sentry.list_issues", "disable:sentry.get_issue", "disable:agent", "sentry.list_issues", "unknown"]));
});

// Closest: "disconnecting one service", whose two connections share one gateway account and workspace.
test("two accounts of one service stay apart: a choice is required, and a saved read never moves", async () => {
  const { asUser, org, project, enable, connect, gatewayAccountId, t } = await fixture();
  const projectId = project._id;
  await enable(projectId);
  const beta = await asUser.action(gateways.add, { organizationId: org._id, name: "Experiments", gatewayKey: "demo_beta_1" });
  await asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId: beta, enable: [projectId] });
  const saved = await connect(projectId, "Alpha");
  const sibling = await connect(projectId, "Beta", "team_eng", beta);
  // The same workspace again is allowed, with its own grant, and can be recognized by its ID.
  const twin = await connect(projectId, "Alpha design", "team_des");
  const rows = async () => (await asUser.query(connectors.settings, { projectId })).accounts;
  expect((await rows()).map((row) => [row.name, row.identityId, row.route?.name, row.resources])).toEqual([
    ["Alpha", "org_acme", "Production", ["team_eng"]],
    ["Beta", "org_beta", "Experiments", ["team_eng"]],
    ["Alpha design", "org_acme", "Production", ["team_des"]],
  ]);
  const ambiguous = { projectId, resourceId: saved.resourceId, operation: saved.operation, input: saved.input };
  await expect(asUser.action(connectors.execute, ambiguous)).rejects.toThrow(errors.missing);

  await asUser.mutation(connectors.edit, { projectId, connectionId: saved.connectionId, name: "Renamed" });
  await asUser.mutation(connectors.edit, { projectId, connectionId: sibling.connectionId, name: "Alpha" });
  const request = vi.fn(composioFixture);
  vi.stubGlobal("fetch", request);
  expect(await asUser.action(connectors.execute, saved)).toMatchObject({ connectionId: saved.connectionId, issue: { url: expect.stringContaining("/acme/") } });
  await asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId, disable: [projectId], reviewed: [saved.connectionId, twin.connectionId] });
  request.mockClear();
  expect(await asUser.action(connectors.execute, saved)).toEqual({ error: errors.blocked });
  expect(request).not.toHaveBeenCalled();
  expect(await asUser.action(connectors.execute, sibling)).toMatchObject({ issue: { url: expect.stringContaining("/beta/") } });

  await enable(projectId);
  await asUser.mutation(connectors.disconnect, { projectId, connectionId: saved.connectionId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  request.mockClear();
  await expect(asUser.action(connectors.execute, saved)).rejects.toThrow(errors.unavailable);
  expect(request).not.toHaveBeenCalled();
  for (const read of [sibling, twin]) expect(await asUser.action(connectors.execute, read)).toHaveProperty("issue");
});

// Closest: "an organization admin manages accounts" above. It covers who may ask, but has no connections to list.
test("the overview lists every project's connections apart, with nothing about what they reach", async () => {
  const { context, asUser, org, project, other, user, gatewayAccountId, enable, disable, connect, t } = await fixture();
  const organizationId = org._id;
  const overview = (caller = asUser, apiKey?: string) => caller.query(connectors.overview, { organizationId, apiKey });
  expect(await overview()).toEqual([]);
  const staging = await asUser.action(gateways.add, { organizationId, name: "Staging", gatewayKey: "demo_beta_1" });
  await asUser.mutation(gateways.update, { organizationId, gatewayAccountId: staging, enable: [project._id] });
  await enable(project._id, other._id);
  const first = await connect(project._id, "Issues");
  const second = await connect(project._id, "Issues 2", "team_eng", staging);
  const elsewhere = await connect(other._id, "Issues");
  const direct = await asUser.mutation(connectors.add, { projectId: project._id, name: "Sites", resources: ["north"], kind: "oauth" });

  // The admin sees a project they aren't a member of, and gets no access to it.
  const admin = await context.user({ name: "Ada" });
  const membership = await context.orgMember(organizationId, admin._id, "admin");
  const asAdmin = context.asUser(admin);
  const rows = await overview(asAdmin);
  await expect(asAdmin.query(connectors.settings, { projectId: other._id })).rejects.toThrow();
  const byId = Object.fromEntries(rows.map((row) => [row.connectionId, row]));
  expect(rows).toHaveLength(4);
  expect(byId[first.connectionId]).toEqual({
    connectionId: first.connectionId,
    project: { projectId: project._id, alias: project.alias, name: project.name },
    provider: "linear",
    service: null,
    name: "Issues",
    health: "connected",
    connectedBy: { name: user.name, avatarUrl: user.avatarUrl ?? null },
    route: { gatewayAccountId, name: "Production" },
  });
  expect(byId[second.connectionId]).toMatchObject({ project: { alias: project.alias }, route: { gatewayAccountId: staging, name: "Staging" } });
  expect(byId[elsewhere.connectionId]).toMatchObject({ name: "Issues", project: { alias: "OTHER" }, route: { gatewayAccountId } });
  expect(byId[direct]).toMatchObject({ provider: "reference", health: "connected", route: null, connectedBy: { name: user.name } });
  // No workspace, team, site, key or upstream authorization.
  expect(JSON.stringify(rows)).not.toMatch(/acme|beta|team_eng|Engineering|north|1234|convoy:/);

  // One lost project blocks one row; a disconnected account keeps its rows visible.
  await disable(other._id);
  await asUser.mutation(gateways.disconnect, { organizationId, gatewayAccountId: staging, reviewed: [second.connectionId] });
  const health = async () => Object.fromEntries((await overview(asAdmin)).map((row) => [row.connectionId, row.health]));
  expect(await health()).toMatchObject({ [first.connectionId]: "connected", [second.connectionId]: "disconnected", [elsewhere.connectionId]: "blocked" });
  await t.run((ctx) => ctx.db.patch("gatewayAccounts", gatewayAccountId, { rejected: true }));
  expect(await health()).toMatchObject({ [first.connectionId]: "expired", [elsewhere.connectionId]: "blocked" });

  // A personal account in a project stays private, and a row from before connectedBy still shows.
  await t.run(async (ctx) => {
    const { projectId, provider, kind, resources, route } = (await ctx.db.get("connectorConnections", first.connectionId))!;
    await ctx.db.insert("connectorConnections", { projectId, provider, kind, resources, route, name: "Private", owner: { kind: "personal", userId: user._id } });
    await ctx.db.patch("connectorConnections", first.connectionId, { connectedBy: undefined });
  });
  const later = await overview(asAdmin);
  expect(later).toHaveLength(4);
  expect(later.find((row) => row.connectionId === first.connectionId)?.connectedBy).toBeNull();

  // Refused on every request: a member who runs a project, another organization, a project's key, a lost role.
  const member = await context.user();
  await context.orgMember(organizationId, member._id, "member");
  await context.projectMember(project._id, member._id, "project-admin");
  const outsider = await context.setupProject();
  const scoped = await asUser.mutation(api.apiKeys.core.create, { name: "Scoped", expiresAt: Date.now() + 86400000, scope: { organizationId, projectIds: [project._id] } });
  const broad = await asUser.mutation(api.apiKeys.core.create, { name: "Broad", expiresAt: Date.now() + 86400000 });
  expect(await overview(t as never, broad.key)).toHaveLength(4);
  await t.run((ctx) => ctx.db.patch("organizationMembers", membership._id, { role: "member" }));
  for (const [caller, apiKey] of [[context.asUser(member)], [outsider.asUser], [asAdmin], [t, scoped.key]] as const)
    await expect(overview(caller as never, apiKey)).rejects.toThrow(errors.overview);
  await expect(t.query(connectors.overview, { organizationId })).rejects.toThrow();
  expect(await outsider.asUser.query(connectors.overview, { organizationId: outsider.org._id })).toEqual([]);
});

/** Answers like the fixture, except for the requests `change` answers itself. It gets the fixture's own answer. */
function altered(change: (path: string, answer: Record<string, unknown>) => unknown) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const answer = await composioFixture(url, init);
    const changed = change(String(url).split("/api/v3.1")[1], answer.ok ? await answer.clone().json() : {});
    return changed instanceof Response ? changed : changed ? Response.json(changed) : answer;
  });
  vi.stubGlobal("fetch", request);
  return request;
}

async function catalogFixture() {
  const base = await fixture();
  const { asUser, project, enable, signIn, gatewayAccountId } = base;
  const projectId = project._id;
  await enable(projectId);
  /** Connects the whole account of a service, with every tool off. */
  async function whole(service: string, on: string[] = [], through = gatewayAccountId) {
    const started = service === "hackernews"
      ? await asUser.action(setups.begin, { projectId, service, gatewayAccountId: through })
      : await signIn(projectId, service, through);
    if ("state" in started) await asUser.action(setups.complete, started);
    const connectionId = await asUser.mutation(setups.create, { projectId, setupId: started.setupId, name: `${service} ${through}`, resourceId: "account", operations: [] });
    if (on.length > 0) await asUser.action(tools.allow, { projectId, connectionId, version: "20261201_00", operations: on });
    return { projectId, connectionId, resourceId: "account" };
  }
  const audited = async (operation: string) => (await base.t.run((ctx) => ctx.db.query("connectorAudit").collect())).filter((row) => row.operation === operation).map((row) => row.outcome);
  return { ...base, projectId, whole, audited };
}
/** What the fixture's tools are at. */
const version = "20261201_00";
const pages = { operation: "NOTION_SEARCH_PAGES", input: JSON.stringify({ query: "roadmap", limit: 5 }) };

// Closest: "an organization admin manages accounts", whose fixture this uses; it never asks what an account can connect.
test("the catalog is read from the gateway once a day, for each account and only for its projects' admins", async () => {
  const { context, asUser, org, project, other, projectId, t } = await catalogFixture();
  const request = vi.fn(composioFixture);
  vi.stubGlobal("fetch", request);
  const { services, complete } = await asUser.action(catalog.list, { projectId });
  expect(complete).toBe(true);
  expect(services.map(({ slug, signIn }) => [slug, signIn])).toEqual([["linear", true], ["sentry", true], ["notion", true], ["typeform", true], ["hackernews", false]]);
  await asUser.action(catalog.list, { projectId });
  expect(request).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
  upstream(() => new Response("{}", { status: 503 }));
  // A list that couldn't be refreshed may miss a service.
  expect(await asUser.action(catalog.list, { projectId })).toEqual({ services, complete: false });

  // Another account may have services of its own. They show only where that account may be used.
  const staging = await asUser.action(gateways.add, { organizationId: org._id, name: "Staging", gatewayKey: "demo_beta_1" }).catch(() => null);
  expect(staging).toBeNull();
  vi.stubGlobal("fetch", composioFixture);
  const beta = await asUser.action(gateways.add, { organizationId: org._id, name: "Staging", gatewayKey: "demo_beta_1" });
  await asUser.action(catalog.list, { projectId });
  altered((path, answer) => path.startsWith("/toolkits?") && { ...answer, items: [{ slug: "private", name: "Private", no_auth: true, meta: {} }] });
  expect(await asUser.action(catalog.list, { projectId })).toEqual({ services, complete });
  await asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId: beta, enable: [projectId] });
  expect((await asUser.action(catalog.list, { projectId })).services.map(({ slug }) => slug)).toEqual([...services.map(({ slug }) => slug), "private"]);
  // One account that doesn't answer hides only its own, and the answer says so.
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query("gatewayCatalogs").collect()) if (row.gatewayAccountId === beta) await ctx.db.delete("gatewayCatalogs", row._id);
  });
  upstream(() => new Response("{}", { status: 503 }));
  expect(await asUser.action(catalog.list, { projectId })).toEqual({ services, complete: false });
  await expect(asUser.action(catalog.list, { projectId: other._id })).rejects.toThrow(errors.account);
  const member = await context.user();
  await context.orgMember(org._id, member._id, "member");
  await context.projectMember(project._id, member._id, "member");
  await expect(context.asUser(member).action(catalog.list, { projectId })).rejects.toThrow();
});

// Closest: "a sign-in belongs to one admin", which grants one team of a service with reads of Convoy's own.
test("any service connects as a whole account, says what its sign-in can do and starts with every tool off", async () => {
  const { asUser, projectId, gatewayAccountId, signIn, connect, whole, t } = await catalogFixture();
  const describe = (service: string) => asUser.action(catalog.describe, { projectId, gatewayAccountId, service });
  expect(await describe("typeform")).toEqual({ name: "Typeform", signIn: true, readOnly: true, tools: 1 });
  expect(await describe("notion")).toEqual({ name: "Notion", signIn: true, readOnly: false, tools: 2 });
  expect(await describe("hackernews")).toEqual({ name: "Hacker News", signIn: false, readOnly: true, tools: 1 });
  for (const service of ["github", "nowhere", "../auth_configs"]) await expect(describe(service)).rejects.toThrow(errors.service);
  await expect(asUser.action(setups.begin, { projectId, gatewayAccountId, service: "github" })).rejects.toThrow(errors.service);
  altered((path, answer) => path.startsWith("/tools?") && { ...answer, items: [] });
  await expect(asUser.action(setups.begin, { projectId, gatewayAccountId, service: "notion" })).rejects.toThrow(errors.noTools);
  // Composio ignores case. A connection with another spelling would lose its icon and its reads.
  const { items } = await (await composioFixture("https://x.test/api/v3.1/toolkits", { headers: { "x-api-key": "demo_acme_1" } })).json();
  altered((path) => path === "/toolkits/NOTION" && items.find((item: { slug: string }) => item.slug === "notion"));
  await expect(asUser.action(setups.begin, { projectId, gatewayAccountId, service: "NOTION" })).rejects.toThrow(errors.service);
  // Convoy's own scopes for Linear are read-only, whatever its catalog entry would ask for.
  altered((path, answer) => path === "/toolkits/linear" && { ...answer, composio_managed_auth: [{ scopes: { available: ["write"] } }] });
  expect(await describe("linear")).toMatchObject({ readOnly: true });

  // A read-only sign-in that came back wider is refused.
  vi.stubGlobal("fetch", composioFixture);
  const wide = await signIn(projectId, "typeform");
  altered((path, answer) => path.startsWith("/connected_accounts/") && { ...answer, requested_user_scopes: ["forms:write"] });
  await expect(asUser.action(setups.complete, wide)).rejects.toThrow(errors.scope);
  vi.stubGlobal("fetch", composioFixture);

  const started = await signIn(projectId, "typeform");
  expect(await asUser.action(setups.complete, started)).toMatchObject({ access: { name: "Typeform", readOnly: true, scopes: ["forms:read", "offline"] } });
  const save = { projectId, setupId: started.setupId, name: "Forms", resourceId: "account", operations: ["TYPEFORM_GET_FORM"] };
  await expect(asUser.mutation(setups.create, save)).rejects.toThrow(errors.toolsLater);
  await expect(asUser.mutation(setups.create, { ...save, resourceId: "team_eng", operations: [] })).rejects.toThrow(errors.resources);
  const forms = await asUser.mutation(setups.create, { ...save, operations: [] });
  const news = await whole("hackernews");
  const linear = await whole("linear");
  const team = await connect(projectId, "One team");
  const rows = new Map((await asUser.query(connectors.settings, { projectId })).accounts.map((row) => [row.connectionId, row]));
  expect(rows.get(forms)).toMatchObject({ service: "Typeform", operations: [], agent: false, identity: null, resourceNames: ["Whole account"] });
  expect(rows.get(linear.connectionId)).toMatchObject({ service: "Linear", operations: [], identity: "acme workspace", resources: ["account"] });
  expect(await asUser.query(connectors.list, { projectId })).toMatchObject([{ connectionId: team.connectionId }]);

  // A connection to one team never becomes the whole account, nor the other way around.
  const move = { projectId, connectionId: team.connectionId, resources: ["account"], expectedResources: ["team_eng"] };
  await expect(asUser.mutation(connectors.edit, move)).rejects.toThrow(errors.resources);
  await expect(asUser.action(tools.allow, { projectId, connectionId: team.connectionId, version, operations: ["LINEAR_LIST_PROJECTS"] })).rejects.toThrow(errors.listed);
  await expect(asUser.action(connectors.refresh, { projectId, connectionId: linear.connectionId })).rejects.toThrow(errors.unsupported);

  // Without a sign-in there is nothing to revoke.
  const request = vi.fn(composioFixture);
  vi.stubGlobal("fetch", request);
  await asUser.mutation(connectors.disconnect, { projectId, connectionId: news.connectionId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  // The one revocation is the refused sign-in above, which expired.
  expect(request.mock.calls.map(([url]) => String(url))).toEqual([expect.stringContaining("/ca_acme_typeform_")]);
});

// Closest: "agents run only the reads an admin turned on", for reads whose list and input are fixed in code.
test("agents find and run only the tools an admin turned on by name", async () => {
  const { context, asUser, org, project, projectId, whole, audited } = await catalogFixture();
  const notion = await whole("notion");
  const target = { projectId, connectionId: notion.connectionId };
  const run = (change: object = {}) => asUser.action(connectors.execute, { ...notion, ...pages, ...change });
  expect((await asUser.action(tools.list, target)).tools.map((tool) => tool.operation)).toEqual(["NOTION_SEARCH_PAGES", "NOTION_GET_PAGE"]);
  expect(await run()).toEqual({ error: errors.toolOff });
  for (const operation of ["NOTION_CREATE_PAGE", "NOTION_EMPTY_TRASH", "TYPEFORM_GET_FORM", "toString"])
    await expect(asUser.action(tools.allow, { ...target, version, operations: ["NOTION_GET_PAGE", operation] })).rejects.toThrow(`${errors.notOffered} ${operation}`);
  await expect(asUser.action(tools.allow, { ...target, version, operations: [] })).rejects.toThrow(errors.toolNames);
  const access = { ...target, capability: "agent" as const, operations: ["NOTION_SEARCH_PAGES"] };
  await expect(asUser.mutation(connectors.setAccess, { ...access, enabled: true })).rejects.toThrow(errors.allowTools);
  await asUser.action(tools.allow, { ...target, version, operations: ["NOTION_SEARCH_PAGES"] });

  const member = await context.user();
  await context.orgMember(org._id, member._id, "member");
  await context.projectMember(project._id, member._id, "member");
  const asMember = context.asUser(member);
  await expect(asMember.action(tools.allow, { ...target, version, operations: ["NOTION_GET_PAGE"] })).rejects.toThrow();
  await expect(asMember.action(tools.list, target)).rejects.toThrow();
  const { key } = await asMember.mutation(api.apiKeys.core.create, { name: "Agent", expiresAt: Date.now() + 86400000 });
  const [listed] = (await context.mcpCall(key, "list_connectors", { projectId })) as Record<string, unknown>[];
  expect(listed).toMatchObject({ service: "Notion", operations: ["NOTION_SEARCH_PAGES"], operationCount: 1, usage: expect.stringContaining("search_connector_tools") });
  expect(JSON.stringify(listed)).not.toMatch(/composio|Production|ca_acme|convoy:/i);
  expect(await context.mcpCall(key, "search_connector_tools", { ...target, query: "page" })).toEqual({ total: 1, tools: [{ operation: "NOTION_SEARCH_PAGES", description: "Fixture tool NOTION_SEARCH_PAGES." }], input: null });
  const described = (await context.mcpCall(key, "search_connector_tools", { ...target, operation: "NOTION_SEARCH_PAGES" })) as { input: string };
  expect(JSON.parse(described.input)).toMatchObject({ required: ["query"], properties: { limit: { type: "integer" } } });
  await expect(asMember.action(tools.find, { ...target, operation: "NOTION_GET_PAGE" })).rejects.toThrow(errors.toolOff);
  const answer = (await context.mcpCall(key, "run_connector", { ...notion, operation: pages.operation, input: { query: "roadmap", limit: 5 } }));
  expect(answer).toMatchObject({ note: null, result: { account: "acme", arguments: { query: "roadmap", limit: 5 } } });

  const request = vi.fn(composioFixture);
  vi.stubGlobal("fetch", request);
  for (const [input, error] of [
    ["{}", "query"],
    [JSON.stringify({ query: "a", limit: "5" }), "limit"],
    [JSON.stringify({ query: "a", limit: 500 }), "limit"],
    [JSON.stringify({ query: "a", team: 1 }), "Unknown input: team"],
    ["[1]", errors.input],
    ["nope", errors.input],
  ])
    expect(await run({ input })).toEqual({ error: expect.stringContaining(error) });
  expect(await run({ resourceId: "team_eng" })).toEqual({ error: errors.denied });
  expect(await run({ operation: "NOTION_GET_PAGE" })).toEqual({ error: errors.toolOff });
  expect(request.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  // A typing error must not look like a revocation.
  const typo = { ...access, operations: ["NOTION_SEARCH_PAGES", "NOTION_SEARCH_PAGE"], enabled: false };
  await expect(asUser.mutation(connectors.setAccess, typo)).rejects.toThrow(`${errors.notOn} NOTION_SEARCH_PAGE`);
  expect(await run()).toHaveProperty("result");
  await asUser.mutation(connectors.setAccess, { ...access, enabled: false });
  expect(await run()).toEqual({ error: errors.toolOff });
  expect(await audited("NOTION_GET_PAGE")).toEqual([]);
  expect(await audited("NOTION_SEARCH_PAGES")).toEqual(["success", ...Array(7).fill("denied"), "success"]);
});

// Closest: the test above. Here what Composio says about a tool changes after an admin turned it on.
test("a tool that loses its read-only mark, starts to cost money or disappears is refused before it runs", async () => {
  const { asUser, projectId, whole } = await catalogFixture();
  const notion = await whole("notion", ["NOTION_SEARCH_PAGES", "NOTION_GET_PAGE"]);
  const target = { projectId, connectionId: notion.connectionId };
  const run = () => asUser.action(connectors.execute, { ...notion, ...pages });
  const one = "/tools/NOTION_SEARCH_PAGES";
  const pinned = `${one}?version=20261201_00`;
  for (const [change, error] of [
    [(path: string, tool: object) => path === one && { ...tool, tags: [] }, errors.unmarked],
    [(path: string, tool: object) => path === pinned && { ...tool, tags: ["readOnlyHint", "destructiveHint"] }, errors.unmarked],
    [(path: string, tool: object) => path === one && { ...tool, tags: ["readOnlyHint", "premium_records"] }, errors.paid],
    [(path: string, tool: object) => path === one && { ...tool, instant: { supported: true } }, errors.paid],
    [(path: string) => path === pinned && new Response("{}", { status: 404 }), errors.gone],
    [(path: string) => path === one && new Response("{}", { status: 404 }), errors.gone],
    [(path: string, tool: object) => path === pinned && { ...tool, version: "20261220_00" }, errors.gone],
    [(path: string, tool: object) => path === pinned && { ...tool, slug: "NOTION_GET_PAGE" }, errors.gone],
    [(path: string) => path === one && new Response("{}", { status: 503 }), errors.unchecked],
  ] as const) {
    const request = altered(change);
    expect(await run()).toEqual({ error });
    expect(request.mock.calls.some(([url]) => String(url).includes("/tools/execute/"))).toBe(false);
  }
  // A published version doesn't change, so a lost mark usually shows in the newest one only.
  altered((path, answer) => {
    if (path === "/toolkits/notion") return { ...answer, meta: { version: "20261220_00" } };
    return path.includes("toolkit_versions=20261220_00") && { items: [{ slug: "NOTION_GET_PAGE", version: "20261220_00", tags: ["readOnlyHint"] }] };
  });
  const listed = async () => (await asUser.action(tools.list, target)).tools.map(({ operation, problem }) => [operation, problem]);
  expect(await listed()).toEqual([["NOTION_SEARCH_PAGES", "unmarked"], ["NOTION_GET_PAGE", null]]);
  // The two lists say why, so no tool is asked about on its own.
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/tools/"))).toEqual([]);
  await asUser.mutation(connectors.setAccess, { ...target, capability: "agent", operations: ["NOTION_SEARCH_PAGES"], enabled: false });
  expect(await listed()).toEqual([["NOTION_GET_PAGE", null]]);
  await expect(asUser.action(tools.allow, { ...target, version, operations: ["NOTION_SEARCH_PAGES"] })).rejects.toThrow(`${errors.notOffered} NOTION_SEARCH_PAGES`);
});

// Closest: the test above, where the version stays and the marks change.
test("a connection's tools stay at their version until an admin accepts the changes", async () => {
  const { asUser, projectId, whole, t } = await catalogFixture();
  const notion = await whole("notion", ["NOTION_GET_PAGE"]);
  const target = { projectId, connectionId: notion.connectionId };
  expect(await asUser.action(tools.update, target)).toMatchObject({ version: "20261201_00", latest: "20261201_00", changed: [], removed: [], added: 0 });
  // The same version has nothing to review, whatever a list leaves out.
  altered((path, answer) => path.startsWith("/tools?") && { ...answer, items: [] });
  const same = await asUser.action(tools.update, target);
  expect(await asUser.action(tools.update, { ...target, accept: same.review })).toMatchObject({ removed: [] });
  expect((await t.run((ctx) => ctx.db.get("connectorConnections", notion.connectionId)))?.operations).toEqual(["NOTION_GET_PAGE"]);
  const next = "20261220_00";
  const tool = { version: next, tags: ["readOnlyHint"], input_parameters: { type: "object", properties: {} } };
  const changed = (path: string, answer: object) => {
    if (path === "/toolkits/notion") return { ...answer, meta: { version: next } };
    return path.startsWith("/tools?") && path.includes(next) && { items: [{ ...tool, slug: "NOTION_SEARCH_PAGES" }, { ...tool, slug: "NOTION_LIST_USERS" }] };
  };
  altered(changed);
  const outdated = await asUser.action(tools.update, target);
  expect(outdated).toMatchObject({ version: "20261201_00", latest: next, changed: [], removed: [{ operation: "NOTION_GET_PAGE", problem: "unmarked" }], added: 1 });
  // Composio's second answer differs from the one that was shown: the tool would stay on.
  altered((path, answer) => (path.includes(next) && path.startsWith("/tools?") ? { items: [{ ...tool, slug: "NOTION_GET_PAGE" }] } : changed(path, answer)));
  await expect(asUser.action(tools.update, { ...target, accept: outdated.review })).rejects.toThrow(errors.reviewAgain);
  altered(changed);
  // Another admin turns on a tool that this review didn't show.
  await asUser.action(tools.allow, { ...target, version: "20261201_00", operations: ["NOTION_SEARCH_PAGES"] });
  await expect(asUser.action(tools.update, { ...target, accept: outdated.review })).rejects.toThrow(errors.reviewAgain);
  const { review, ...shown } = await asUser.action(tools.update, target);
  expect(shown).toMatchObject({ changed: [{ operation: "NOTION_SEARCH_PAGES" }], removed: [{ operation: "NOTION_GET_PAGE", problem: "unmarked" }], added: 1 });
  // The number of new tools was shown too. One that is on already isn't new, though the old version's list is empty.
  altered((path, answer) => (path.startsWith("/tools?") && !path.includes(next) ? { ...answer, items: [] } : changed(path, answer)));
  const emptied = await asUser.action(tools.update, target);
  expect(emptied).toMatchObject({ added: 1, changed: [{ operation: "NOTION_SEARCH_PAGES" }] });
  altered((path, answer) => {
    if (path.startsWith("/tools?") && path.includes(next)) return { items: ["NOTION_SEARCH_PAGES", "NOTION_LIST_USERS", "NOTION_LIST_TEAMS"].map((slug) => ({ ...tool, slug })) };
    return path.startsWith("/tools?") ? { ...answer, items: [] } : changed(path, answer);
  });
  expect((await asUser.action(tools.update, target)).review).not.toBe(emptied.review);
  altered(changed);
  const stored = () => t.run((ctx) => ctx.db.get("connectorConnections", notion.connectionId));
  const access = { ...target, capability: "agent" as const, operations: ["NOTION_GET_PAGE"] };
  // The same, while Convoy is moving the connection.
  let raced = false;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/toolkits/notion") && !raced) {
      raced = true;
      await asUser.mutation(connectors.setAccess, { ...access, enabled: false });
    }
    const answer = await composioFixture(url, init);
    const other = changed(String(url).split("/api/v3.1")[1], answer.ok ? await answer.clone().json() : {});
    return other instanceof Response ? other : other ? Response.json(other) : answer;
  });
  await expect(asUser.action(tools.update, { ...target, accept: review })).rejects.toThrow(errors.reviewAgain);
  expect(await stored()).toMatchObject({ access: { version: "20261201_00" }, operations: ["NOTION_SEARCH_PAGES"] });
  altered(changed);
  await asUser.action(tools.update, { ...target, accept: (await asUser.action(tools.update, target)).review });
  expect(await stored()).toMatchObject({ access: { version: next }, operations: ["NOTION_SEARCH_PAGES"] });
  // The page still showed the old version.
  await expect(asUser.action(tools.allow, { ...target, version: "20261201_00", operations: ["NOTION_LIST_USERS"] })).rejects.toThrow(errors.reviewAgain);

  // One that the newest version retires runs until the update, which says that it goes off.
  const last = "20261230_00";
  altered((path, answer) => {
    if (path === "/toolkits/notion") return { ...answer, meta: { version: last } };
    const retired = { ...tool, slug: "NOTION_SEARCH_PAGES", version: path.includes(next) ? next : last, is_deprecated: !path.includes(next) };
    return path.startsWith("/tools?") && { items: [retired] };
  });
  expect((await asUser.action(tools.list, target)).tools).toMatchObject([{ operation: "NOTION_SEARCH_PAGES", problem: null }]);
  expect((await asUser.action(tools.update, target)).removed).toMatchObject([{ operation: "NOTION_SEARCH_PAGES", problem: "dropped" }]);
});

// Closest: "an uncertain read stays uncertain", for a read whose answer has a fixed shape.
test("a tool's answer is cut when it is long, its own error is passed on, and lost access withholds it", async () => {
  const { asUser, org, projectId, other, enable, disable, whole, gatewayAccountId, audited } = await catalogFixture();
  const news = await whole("hackernews", ["HACKERNEWS_GET_USER"]);
  const notion = await whole("notion", ["NOTION_SEARCH_PAGES"]);
  const run = () => asUser.action(connectors.execute, { ...notion, ...pages });
  const executed = (answer: () => unknown) => altered((path) => path.startsWith("/tools/execute/") && answer());
  executed(() => ({ successful: true, data: { $odd: "x".repeat(70_000) } }));
  const cut = await run();
  expect(cut).toMatchObject({ note: expect.stringContaining("60000 of 70011 characters") });
  expect("result" in cut && cut.result.length).toBe(60_000);
  executed(() => ({ successful: false, error: `No access ${"y".repeat(900)}` }));
  const refused = await run();
  expect("error" in refused && [refused.error.slice(0, 33), refused.error.length]).toEqual(["The service answered: No access y", 522]);
  executed(() => new Response("{}", { status: 503 }));
  expect(await run()).toEqual({ error: errors.uncertain });

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url).includes("/tools/execute/")) await disable(projectId);
    return composioFixture(url, init);
  });
  expect(await run()).toEqual({ error: errors.denied });
  expect(await audited("NOTION_SEARCH_PAGES")).toEqual(["success", "provider", "uncertain", "denied"]);
  // Blocked: nothing runs, nothing is found and nothing more is turned on.
  const target = { projectId, connectionId: notion.connectionId };
  expect(await run()).toEqual({ error: errors.blocked });
  await expect(asUser.action(tools.find, target)).rejects.toThrow(errors.blocked);
  await expect(asUser.action(tools.allow, { ...target, version, operations: ["NOTION_GET_PAGE"] })).rejects.toThrow(errors.blocked);

  // Another project never reaches it, whatever it may use itself.
  await enable(projectId, other._id);
  vi.stubGlobal("fetch", composioFixture);
  await expect(asUser.action(connectors.execute, { ...notion, ...pages, projectId: other._id })).rejects.toThrow(errors.unavailable);
  await expect(asUser.action(tools.find, { ...target, projectId: other._id })).rejects.toThrow(errors.unavailable);
  await expect(asUser.action(tools.update, { ...target, projectId: other._id })).rejects.toThrow(errors.unavailable);
  // The service without sign-in runs without an account at the gateway.
  const request = vi.fn(composioFixture);
  vi.stubGlobal("fetch", request);
  expect(await asUser.action(connectors.execute, { ...news, operation: "HACKERNEWS_GET_USER", input: JSON.stringify({ query: "pg" }) })).toHaveProperty("result");
  expect(String(request.mock.calls.at(-1)?.[1]?.body)).not.toContain("connected_account_id");

  // A refused key stops the account for searches too.
  upstream(() => new Response("{}", { status: 401 }));
  await expect(asUser.action(tools.find, target)).rejects.toThrow(errors.expired);
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts[0]).toMatchObject({ gatewayAccountId, health: "expired" });
});
