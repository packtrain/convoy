import { afterEach, expect, test, vi } from "vitest";
import { createTestContext } from "../../convex-testing";
import { api } from "../_generated/api";
import { openCredential } from "./lib/credentials";

const connectors = api.integrations.connectors;
const first = btoa("a".repeat(32));
const second = btoa("b".repeat(32));
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  const context = createTestContext();
  const setup = await context.setupProject();
  vi.stubEnv("CONVEX_CLOUD_URL", "https://fixture.convex.cloud");
  vi.stubEnv("REFERENCE_CONNECTOR_URL", "https://fixture.convex.cloud");
  vi.stubEnv("CONNECTOR_ENV", "test");
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ first }));
  const account = { projectId: setup.project._id, name: "Alpha", kind: "oauth" as const, resources: ["north", "south"] };
  return { ...setup, context, account };
}

test("production and mismatched deployments cannot enable fixture accounts", async () => {
  const { asUser, account } = await fixture();
  vi.stubEnv("CONNECTOR_ENV", "production");
  await expect(asUser.mutation(connectors.add, account)).rejects.toThrow("disabled");
  vi.stubEnv("CONNECTOR_ENV", "dev");
  vi.stubEnv("REFERENCE_CONNECTOR_URL", "https://other.convex.cloud");
  await expect(asUser.mutation(connectors.add, account)).rejects.toThrow("disabled");
});

test("the API key account only discovers and grants south", async () => {
  const { asUser, account } = await fixture();
  await expect(asUser.mutation(connectors.add, { ...account, kind: "apiKey" })).rejects.toThrow("valid resources");
  const settings = await asUser.query(connectors.settings, { projectId: account.projectId });
  expect(settings.sites?.apiKey).toEqual([{ id: "south", name: "South" }]);
  const projectId = account.projectId;
  for (const mode of ["native", "tools"] as const) {
    const connectionId = await asUser.mutation(connectors.add, { ...account, name: mode, mode, kind: "apiKey", resources: ["south"] });
    const target = { projectId, connectionId, enabled: true };
    const native = mode === "native";
    await expect(asUser.mutation(connectors.setAccess, { ...target, capability: native ? "agent" : "native" })).rejects.toThrow("support");
    await asUser.mutation(connectors.setAccess, { ...target, capability: native ? "native" : "agent" });
    const site = { projectId, connectionId, resourceId: "south" };
    expect(await asUser.mutation(connectors.view, site)).toHaveProperty(native ? "count" : "error");
    expect(await asUser.mutation(connectors.run, { ...site, operation: "read" })).toHaveProperty(native ? "error" : "count");
  }
  expect((await asUser.query(connectors.settings, { projectId })).accounts).toMatchObject([
    { native: true, agent: null, supportsEvents: false }, { native: null, agent: true, supportsEvents: false },
  ]);
});

test.each(["oauth", "apiKey"] as const)("a bad new key preserves %s credentials for retry", async (kind) => {
  const { asUser, account, t } = await fixture();
  const projectId = account.projectId;
  const connectionId = await asUser.mutation(connectors.add, { ...account, kind, resources: ["south"] });
  const read = { projectId, connectionId, operation: "read", resourceId: "south" };
  await asUser.mutation(connectors.setAccess, { projectId, connectionId, capability: "agent", enabled: true });
  const stored = () => t.run(ctx => ctx.db.get("connectorConnections", connectionId));
  const original = await stored();
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second: "YWJj", first }));
  expect.soft((await asUser.query(connectors.settings, { projectId })).sites).toBeNull();
  expect.soft(await asUser.mutation(connectors.run, read).catch(() => null)).toEqual({ error: expect.stringContaining("credential") });
  expect.soft(await t.run(ctx => ctx.db.query("connectorAudit").order("desc").first())).toMatchObject({ outcome: "credential" });
  expect(await stored()).toEqual(original);
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second, first }));
  expect(await asUser.mutation(connectors.run, read)).toMatchObject({ count: 7 });
  expect((await stored())?.sealed?.keyId).toBe("second");
});

test("failed reads commit safe audit outcomes without recording attacker input", async () => {
  const { asUser, account, t } = await fixture();
  const connectionId = await asUser.mutation(connectors.add, account);
  const read = { projectId: account.projectId, connectionId, operation: "read", resourceId: "north" };
  await asUser.mutation(connectors.setAccess, { projectId: account.projectId, connectionId, capability: "agent", enabled: true });
  vi.stubEnv("CONNECTOR_KEYS", "{}");
  for (const args of [read, { ...read, resourceId: "untrusted" }, { ...read, operation: "untrusted" }]) {
    await asUser.mutation(connectors.run, args).catch(() => null);
  }
  const audit = await t.run(ctx => ctx.db.query("connectorAudit").collect());
  expect(audit.slice(2).map(entry => entry.outcome)).toEqual(["credential", "denied", "unknown"]);
  expect(JSON.stringify(audit)).not.toContain("untrusted");
});

test("stale changes cannot restore revoked grants", async () => {
  const { asUser, account, t } = await fixture();
  const connectionId = await asUser.mutation(connectors.add, account);
  const target = { projectId: account.projectId, connectionId };
  await asUser.mutation(connectors.setAccess, { ...target, capability: "agent", enabled: true });
  await asUser.mutation(connectors.edit, { ...target, resources: ["north"], expectedResources: account.resources });
  await asUser.mutation(connectors.edit, { ...target, name: "Rename" });
  await expect(asUser.mutation(connectors.edit, { ...target, resources: ["south"], expectedResources: account.resources })).rejects.toThrow("changed");
  expect(await asUser.mutation(connectors.run, { ...target, operation: "read", resourceId: "south" })).toMatchObject({ error: expect.stringContaining("granted") });
  const audit = await t.run(ctx => ctx.db.query("connectorAudit").collect());
  expect(audit).toContainEqual(expect.objectContaining({ removed: ["south"] }));
  expect(audit.at(-1)?.outcome).toBe("denied");
});

test("disabled providers allow disconnect and project removal erases only its own credentials and audit", async () => {
  const { asUser, account, t, context, org, user } = await fixture();
  const other = await context.project(org._id, user._id, { alias: "OTHER" });
  const keep = await asUser.mutation(connectors.add, { ...account, projectId: other._id });
  const remove = await asUser.mutation(connectors.add, account);
  const connectionId = await asUser.mutation(connectors.add, { ...account, name: "Beta" });
  vi.stubEnv("CONNECTOR_ENV", "production");
  vi.stubEnv("CONNECTOR_KEYS", "{}");
  await asUser.mutation(connectors.disconnect, { projectId: account.projectId, connectionId });
  await asUser.mutation(api.projects.core.remove, { id: account.projectId });
  await t.finishInProgressScheduledFunctions();
  expect(await t.run(ctx => ctx.db.get("connectorConnections", remove))).toBeNull();
  expect(await t.run(ctx => ctx.db.get("connectorConnections", keep))).not.toBeNull();
  expect((await t.run(ctx => ctx.db.query("connectorAudit").collect())).map(row => row.projectId)).toEqual([other._id]);
});

test("project grants pin scheduled reads, rotate credentials and disconnect independently", async () => {
  const context = createTestContext();
  const { asUser, project, org, user, t } = await context.setupProject();
  const projectId = project._id;
  vi.stubEnv("CONNECTOR_ENV", "test");
  const other = await context.project(org._id, user._id, { alias: "OTHER" });
  vi.stubEnv("CONVEX_CLOUD_URL", "https://fixture.convex.cloud");
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ first }));
  expect(await asUser.query(connectors.list, { projectId })).toEqual([]);
  const account = { projectId, name: "Alpha", kind: "oauth" as const, resources: ["north"] };
  await expect(asUser.mutation(connectors.add, account)).rejects.toThrow("disabled");
  vi.stubEnv("REFERENCE_CONNECTOR_URL", "https://fixture.convex.cloud");
  const connectionId = await asUser.mutation(connectors.add, account);
  await expect(asUser.mutation(connectors.add, { ...account, name: " alpha " })).rejects.toThrow("name");
  const beta = await asUser.mutation(connectors.add, { ...account, name: "Beta", kind: "apiKey", resources: ["south"] });
  const read = { projectId, operation: "read", resourceId: "north" };
  await expect(asUser.mutation(connectors.run, read)).rejects.toThrow("Choose a connection ID from the workspace");
  const saved = { ...read, connectionId };
  const target = { projectId, connectionId };
  const site = { ...target, resourceId: "north" };
  const enable = { ...target, capability: "agent" as const, enabled: true };
  await t.run(ctx => ctx.db.patch("connectorConnections", connectionId, { agent: undefined, native: undefined }));
  expect((await asUser.query(connectors.settings, { projectId })).accounts[0]).toMatchObject({ native: false, agent: false, supportsEvents: true });
  expect(await asUser.query(connectors.list, { projectId })).toEqual([]);
  expect(await asUser.mutation(connectors.run, saved)).toHaveProperty("error");
  expect(await asUser.mutation(connectors.view, site)).toHaveProperty("error");
  const admin = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86400000 });
  await t.mutation(connectors.setAccess, { ...enable, apiKey: admin.key });
  expect(await asUser.mutation(connectors.view, site)).toHaveProperty("error");
  await asUser.mutation(connectors.setAccess, { ...enable, connectionId: beta });
  const member = await context.user();
  await context.orgMember(org._id, member._id, "member");
  const teammate = context.asUser(member);
  await expect(teammate.mutation(connectors.run, saved)).rejects.toThrow();
  await context.projectMember(projectId, member._id, "member");
  await expect(teammate.mutation(connectors.setAccess, enable)).rejects.toThrow();
  await expect(asUser.mutation(connectors.view, { ...site, projectId: other._id })).rejects.toThrow("unavailable");
  await expect(teammate.mutation(connectors.disconnect, { projectId, connectionId })).rejects.toThrow();
  await expect(asUser.mutation(connectors.run, { ...saved, projectId: other._id })).rejects.toThrow("unavailable");
  expect(await asUser.mutation(connectors.run, { ...saved, resourceId: "south" })).toMatchObject({ error: expect.stringContaining("granted") });
  const stored = () => t.run(ctx => ctx.db.get("connectorConnections", connectionId));
  const before = await stored();
  expect(JSON.stringify(before)).not.toContain("refreshToken");
  expect(await asUser.mutation(connectors.run, saved)).toEqual({ connectionId, resourceId: "north", count: 12 });
  const refreshed = await stored();
  expect(new Uint8Array(refreshed!.sealed!.ciphertext)).not.toEqual(new Uint8Array(before!.sealed!.ciphertext));
  await asUser.mutation(connectors.edit, { projectId, connectionId, name: "Renamed" });
  const { key } = await teammate.mutation(api.apiKeys.core.create, { name: "Agent", expiresAt: Date.now() + 86400000 * 30 });
  expect(await context.mcpCall(key, "list_connectors", { projectId })).toMatchObject([{ connectionId, name: "Renamed" }, { connectionId: beta }]);
  expect(await context.mcpCall(key, "run_connector", saved)).toEqual({ connectionId, resourceId: "north", count: 12 });
  await asUser.mutation(connectors.setAccess, { ...enable, capability: "native" });
  await asUser.mutation(connectors.setAccess, { ...enable, enabled: false });
  expect(await context.mcpCall(key, "list_connectors", { projectId })).toMatchObject([{ connectionId: beta }]);
  expect(await context.mcpCall(key, "run_connector", saved)).toContain("granted");
  expect(await t.mutation(connectors.run, { ...saved, apiKey: key })).toHaveProperty("error");
  expect(await asUser.mutation(connectors.view, site)).toMatchObject({ count: 12 });
  await expect(teammate.mutation(connectors.view, site)).rejects.toThrow();
  await asUser.mutation(connectors.setAccess, enable);
  expect(new Uint8Array((await stored())!.sealed!.ciphertext)).toEqual(new Uint8Array(refreshed!.sealed!.ciphertext));
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second }));
  expect(await asUser.mutation(connectors.run, saved)).toMatchObject({ error: expect.stringContaining("credential") });
  vi.stubEnv("CONNECTOR_KEYS", JSON.stringify({ second, first }));
  await asUser.mutation(connectors.run, saved);
  expect((await stored())?.sealed?.keyId).toBe("second");
  const oldKey = await t.run(ctx => ctx.db.get("connectorConnections", beta));
  const old = await openCredential(oldKey!.sealed!, `reference:${projectId}:${beta}`);
  await expect(openCredential(oldKey!.sealed!, `reference:${projectId}:${connectionId}`)).rejects.toThrow("credential");
  await asUser.mutation(connectors.rotate, { projectId, connectionId: beta });
  const rotated = await t.run(ctx => ctx.db.get("connectorConnections", beta));
  const replacement = await openCredential(rotated!.sealed!, `reference:${projectId}:${beta}`);
  expect(replacement.credential.token).not.toEqual(old.credential.token);
  const list = await asUser.query(connectors.list, { projectId });
  expect(list.map(item => item.name)).toEqual(["Renamed", "Beta"]);
  expect(JSON.stringify(list)).not.toMatch(/sealed|token|ciphertext/i);
  await asUser.mutation(connectors.edit, { projectId, connectionId, expectedResources: ["north"], resources: ["south"] });
  expect(await teammate.mutation(connectors.run, saved)).toMatchObject({ error: expect.stringContaining("granted") });
  expect(await asUser.mutation(connectors.view, site)).toHaveProperty("error");
  expect(await asUser.mutation(connectors.view, { ...site, resourceId: "south" })).toMatchObject({ count: 7 });
  await asUser.mutation(connectors.disconnect, { projectId, connectionId });
  expect(await stored()).toBeNull();
  await expect(asUser.mutation(connectors.run, saved)).rejects.toThrow("unavailable");
  await expect(asUser.mutation(connectors.view, site)).rejects.toThrow("unavailable");
  expect(await asUser.mutation(connectors.run, { ...read, connectionId: beta, resourceId: "south" })).toMatchObject({ count: 7 });
  const audit = await t.run(ctx => ctx.db.query("connectorAudit").collect());
  expect(audit.filter(entry => entry.operation === "refresh")).toHaveLength(1);
  expect(audit.some(entry => entry.outcome === "credential")).toBe(true);
  expect(JSON.stringify(audit)).not.toMatch(/sealed|token|ciphertext/i);
  expect(JSON.stringify([audit, list, rotated])).not.toContain(replacement.credential.token);
});
