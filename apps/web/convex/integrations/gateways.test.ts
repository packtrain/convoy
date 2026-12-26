// New file: connectors.test.ts covers connections that hold their own credential. These need an organization's
// gateway account, projects enabled on it and a sign-in, which its fixture has no notion of.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestContext } from "../../convex-testing";
import { composioFixture } from "@convoy/integrations";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { errors } from "./errors";

const { connectors, gateways, setups } = api.integrations;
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

  async function signIn(projectId: Id<"projects">) {
    const { url } = await asUser.action(setups.begin, { projectId, gatewayAccountId });
    const query = new URL(url).searchParams;
    return { projectId, setupId: query.get("setup") as Id<"connectorSetups">, state: query.get("state")! };
  }
  async function connect(projectId: Id<"projects">, name: string, teamId = "team_eng") {
    const { setupId, state } = await signIn(projectId);
    await asUser.action(setups.complete, { projectId, setupId, state });
    const connectionId = await asUser.mutation(setups.create, { projectId, setupId, name, teamId, agent: true });
    return { projectId, connectionId, resourceId: teamId, operation: "linear.get_issue", input: { issue: teamId === "team_eng" ? "ENG-7" : "DES-7" } };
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
  expect(listed).toMatchObject({ available: true, accounts: [{ name: "Production", identity: "acme", keyHint: "1234", health: "connected" }] });
  expect(listed.accounts[0].projects.map((item) => item.enabled)).toEqual([false, false]);
  const stored = await t.run((ctx) => ctx.db.query("gatewayAccounts").collect());
  expect(JSON.stringify([listed, stored])).not.toContain("demo_acme");

  const add = { organizationId, name: "Staging", gatewayKey: "demo_beta_1" };
  await expect(asUser.action(gateways.add, { ...add, name: " production " })).rejects.toThrow(errors.duplicate);
  await expect(asUser.action(gateways.add, { ...add, gatewayKey: "demo_acme_9" })).rejects.toThrow(errors.gatewayTwice);
  await expect(asUser.action(gateways.add, { ...add, gatewayKey: "ck_consumer" })).rejects.toThrow("ck_");
  await expect(asUser.action(gateways.add, { ...add, gatewayKey: "wrong" })).rejects.toThrow(errors.gatewayKey);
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

  const { url } = await asUser.action(setups.begin, { projectId, gatewayAccountId });
  expect(new URL(url).searchParams.get("gateway")).toBe(gatewayAccountId);
  const { setupId, state } = await signIn(projectId);
  await expect(asUser.mutation(setups.create, { projectId, setupId, name: "Early", teamId: "team_eng", agent: false })).rejects.toThrow(errors.setup);
  await expect(asUser.action(setups.complete, { projectId, setupId, state: "guess" })).rejects.toThrow(errors.setup);
  const colleague = await context.user();
  await context.orgMember(org._id, colleague._id, "admin");
  await context.projectMember(projectId, colleague._id, "project-admin");
  await expect(context.asUser(colleague).action(setups.complete, { projectId, setupId, state })).rejects.toThrow(errors.setup);

  const done = await asUser.action(setups.complete, { projectId, setupId, state });
  expect(done).toMatchObject({ gateway: { gatewayAccountId }, workspace: { identity: { name: "acme workspace" } } });
  expect(done.workspace?.teams.map((team) => team.name)).toEqual(["Engineering", "Design"]);
  const create = { projectId, setupId, name: "Engineering", teamId: "team_eng", agent: false };
  // The return address names the project by an alias that another project may have taken since.
  await expect(asUser.action(setups.complete, { projectId: other._id, setupId, state })).rejects.toThrow(errors.setup);
  await expect(asUser.mutation(setups.create, { ...create, projectId: other._id })).rejects.toThrow(errors.setup);
  await expect(asUser.mutation(setups.create, { ...create, teamId: "team_forged" })).rejects.toThrow(errors.resources);
  await asUser.mutation(setups.create, create);
  await expect(asUser.mutation(setups.create, { ...create, name: "Again" })).rejects.toThrow(errors.setup);

  const [row] = (await asUser.query(connectors.settings, { projectId })).accounts;
  expect(row).toMatchObject({ health: "connected", agent: false, native: null, identity: "acme workspace", resourceNames: ["Engineering"], route: { name: "Production" } });
  expect(await asUser.query(connectors.list, { projectId })).toEqual([]);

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
  expect(await asUser.action(setups.complete, started)).toEqual({ gateway: { gatewayAccountId, name: "Production" }, workspace: null });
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
  expect(await context.mcpCall(key, "run_connector", alpha)).toMatchObject({ issue: { title: "Engineering fixture issue" } });

  await expect(asUser.action(connectors.execute, { ...alpha, projectId: other._id })).rejects.toThrow(errors.unavailable);
  await expect(context.asUser(member).action(connectors.execute, beta)).rejects.toThrow();
  for (const [change, error] of [
    [{ resourceId: "team_des" }, errors.denied],
    [{ input: { issue: "DES-7" } }, errors.notFound],
    [{ input: { issue: "NOPE-7" } }, errors.notFound],
    [{ input: { issue: "mutation { x }" } }, "ENG-123"],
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
  const { context, asUser, org, user, project, other, enable, disable, connect, gatewayAccountId, t } = await fixture();
  await enable(project._id, other._id);
  const alpha = await connect(project._id, "Alpha");
  const beta = await connect(other._id, "Beta");
  const pending = await asUser.action(setups.begin, { projectId: project._id, gatewayAccountId });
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
  await expect(asUser.mutation(connectors.setAccess, { ...access, enabled: true })).rejects.toThrow(errors.blocked);
  const query = new URL(pending.url).searchParams;
  const late = { projectId: project._id, setupId: query.get("setup") as Id<"connectorSetups">, state: query.get("state")! };
  await expect(asUser.action(setups.complete, late)).rejects.toThrow(errors.gatewayUnavailable);

  await enable(project._id);
  await asUser.mutation(connectors.setAccess, { ...access, enabled: true });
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
  const { projectId, setupId, state } = await signIn(project._id);
  await asUser.action(setups.complete, { projectId, setupId, state });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    vi.stubGlobal("fetch", composioFixture);
    await asUser.mutation(setups.create, { projectId, setupId, name: "Late", teamId: "team_eng", agent: true });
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
    await expect(asUser.action(setups.begin, { projectId: project._id, gatewayAccountId })).rejects.toThrow(errors.gatewayUnavailable);
    expect(await asUser.query(connectors.settings, { projectId: project._id })).toMatchObject({ gateways: null, accounts: [{ health: "off" }] });
  }
  // Fixture mode never touches an account added with live calls, not even to revoke; nor the other way around.
  vi.stubEnv("COMPOSIO_MODE", "fixture");
  expect((await asUser.query(gateways.list, { organizationId: org._id })).accounts[0].health).toBe("off");
  expect(await asUser.action(connectors.execute, alpha)).toEqual({ error: errors.gatewayOff });
  await expect(asUser.action(gateways.rotate, { organizationId: org._id, gatewayAccountId, gatewayKey: "demo_acme_2" })).rejects.toThrow(errors.gatewayOff);
  const fake = await asUser.action(gateways.add, { organizationId: org._id, name: "Fake", gatewayKey: "demo_fake_1" });
  await asUser.mutation(gateways.update, { organizationId: org._id, gatewayAccountId: fake, enable: [project._id] });
  const { url } = await asUser.action(setups.begin, { projectId: project._id, gatewayAccountId: fake });
  vi.stubEnv("COMPOSIO_MODE", "live");
  await asUser.mutation(setups.cancel, { setupId: new URL(url).searchParams.get("setup") as Id<"connectorSetups"> });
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
  await expect(asUser.action(setups.begin, { projectId: project._id, gatewayAccountId: fake })).rejects.toThrow(errors.gatewayUnavailable);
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
