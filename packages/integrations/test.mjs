import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eventExtras } from "./event-extras.ts";
import { belongsTo, findList, listsIds, readRows } from "./event-choices.ts";
import {
  checkSettings,
  composio,
  composioFixture,
  eventItem,
  eventItemKey,
  fieldValues,
  eventLines,
  eventParts,
  eventTitle,
  isReadScope,
  readDelivery,
  readsOutsiders,
  execute,
  idInLink,
  gatewayOperation,
  gatewayService,
  gatewayServices,
  referenceAccount,
  referenceFixture,
  registry,
  toolEffect,
} from "./index.ts";

/** The tools around each setting's own words, from Composio's catalog of 1 January 2027: [slug, required inputs, description where it counts]. */
const realLists = JSON.parse(readFileSync(new URL("./setting-lists.json", import.meta.url), "utf8"));

test("an in-memory host discovers, refreshes and reads without Convoy", async () => {
  const native = referenceFixture("native");
  assert.deepEqual(native.actions, {});
  assert.deepEqual(native.events, {});
  assert.equal(native.readSite.run(native.connect("apiKey"), "south").count, 7);
  assert.deepEqual(Object.keys(referenceFixture("tools").actions), ["read"]);
  assert.deepEqual(referenceFixture("tools").events, {});
  const reference = referenceAccount();
  const providers = registry([reference]);
  assert.throws(() => registry([reference, reference]));
  const provider = providers.get("reference");
  const credentials = new Map();
  for (const kind of ["oauth", "apiKey"]) {
    const credential = provider.connect(kind);
    credentials.set(kind, credential);
    const [resource] = await provider.discover(credential);
    const result = await execute(provider, provider.actions.read, {
      credential: credentials.get(kind),
      resourceId: resource.id,
      now: 100,
      save: (next) => credentials.set(kind, next),
    });
    assert.equal(result.resourceId, kind === "oauth" ? "north" : "south");
    assert.equal(credentials.get(kind) !== credential, kind === "oauth");
    assert.equal(JSON.stringify(result).includes(credential.token), false);
    assert.deepEqual(
      await execute(provider, provider.actions.read, {
        credential: credentials.get(kind),
        resourceId: resource.id,
        now: 101,
        save: assert.fail,
      }),
      result
    );
  }
});

test("a failed read keeps the rotated refresh token for retry", async () => {
  const reference = referenceAccount();
  const original = reference.connect("oauth");
  let saved = original;
  const request = {
    credential: original,
    resourceId: "missing",
    now: 100,
    save: (next) => {
      saved = next;
    },
  };
  await assert.rejects(execute(reference, reference.actions.read, request), /Unavailable/);
  assert.notEqual(saved.refreshToken, original.refreshToken);
  assert.throws(() => reference.refresh(original, 101));
  const retry = await execute(reference, reference.actions.read, {
    ...request,
    credential: saved,
    resourceId: "north",
  });
  assert.equal(retry.count, 12);
});

test("the issuer rejects replaced, revoked and unissued keys", () => {
  const oauth = referenceAccount();
  const token = oauth.connect("oauth");
  const other = referenceAccount();
  const key = other.connect("apiKey");
  const discovered = oauth.discover(token);
  discovered.reverse()[0].name = "Edited";
  assert.deepEqual(other.discover(key), [{ id: "south", name: "South" }]);
  assert.throws(() => other.actions.read.run(key, "north"));
  assert.equal(other.actions.read.run(key, "south").count, 7);
  const reference = referenceAccount();
  const original = reference.connect("apiKey");
  const replacement = reference.connect("apiKey");
  const read = (credential) => reference.actions.read.run(credential, "south");
  assert.throws(() => read(original));
  assert.throws(() => read({ kind: "apiKey", token: "arbitrary" }));
  assert.equal(read(replacement).count, 7);
  reference.revoke(replacement);
  assert.throws(() => read(replacement));
});

test("verify the original bytes before normalizing a fixture", async () => {
  const body = '{"id":"evt1","site":"north","count":4}';
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const event = referenceAccount().events.changed;
  assert.deepEqual(await event.verifyAndNormalize(body, signature, key), {
    id: "evt1",
    resourceId: "north",
    data: { count: 4 },
  });
  assert.equal(await event.verifyAndNormalize(body + " ", signature, key), null);
});

// Composio's own answers, recorded 26 December 2026. IDs are replaced; secrets and unread fields are left out.
const live = {
  paidTool: { slug: "ZOHO_SHEET_FETCH_RECORDS", name: "Fetch records", version: "00000000_00", scopes: [], scope_requirements: null, tags: ["readOnlyHint", "premium_records", "idempotentHint"], no_auth: false, is_deprecated: false },
  instantTool: { instant: { supported: true }, slug: "GOOGLE_MAPS_AUTOCOMPLETE", name: "Autocomplete Place Predictions", version: "20261204_00", scopes: ["https://www.googleapis.com/auth/cloud-platform"], scope_requirements: null, tags: ["important", "openWorldHint", "readOnlyHint", "Places search & details"], no_auth: false, is_deprecated: false },
  sessionInfo: {
    error: {
      message: "Project API key is not allowed for this endpoint",
      code: 908,
      slug: "Auth_ProjectAPIKeyNotAllowed",
      status: 403,
      suggested_fix: "Please use a user API key instead.",
    },
  },
  uploadRequest: { id: "00000000-0000-4000-8000-000000000001", key: "project_scope/ok_Org1/pr_Project1/files/abc123.txt", type: "new", metadata: { storage_backend: "s3" } },
  authConfigs: {
    items: [
      ["ac_Sentry1", "sentry", ["org:read", "event:read"]],
      ["ac_Linear1", "linear", ["read"]],
    ].map(([id, slug, scopes]) => ({
      id,
      name: "Convoy read-only",
      auth_scheme: "OAUTH2",
      is_composio_managed: true,
      credentials: { scopes },
      status: "ENABLED",
      toolkit: { slug },
      type: "default",
    })),
    current_page: 1,
    total_pages: 1,
    total_items: 2,
    next_cursor: null,
  },
  link: { connected_account_id: "ca_Linear1", redirect_url: "https://connect.composio.dev/link/lk_1" },
  pendingAccount: {
    id: "ca_Linear1",
    toolkit: { slug: "linear" },
    auth_config: { id: "ac_Linear1", auth_scheme: "OAUTH2", is_composio_managed: true, is_disabled: false },
    status: "INITIALIZING",
    status_reason: null,
    is_disabled: false,
    requested_scopes: ["read"],
    requested_user_scopes: [],
  },
  linear: (data) => ({
    data: { composio_execution_message: null, data, errors: null, extensions: null },
    successful: true,
    error: null,
    log_id: "log_1",
  }),
  linearIssue: {
    assignee: { name: "Sam Example" },
    identifier: "ENG-1",
    priorityLabel: "Medium",
    state: { name: "Backlog" },
    team: { id: "team_eng" },
    title: "Made-up issue",
    updatedAt: "2026-12-26T00:00:00.000Z",
    url: "https://linear.app/example/issue/ENG-1/made-up-issue",
  },
  // The same for an unknown number, an unknown team key and an unknown UUID. The explanation is shortened.
  linearMissing:
    "Message: Entity not found: Issue | Code: INPUT_ERROR | Path: issue | Locations: line 1 col 24 | Details: Could not find referenced Issue. | EXPLANATION: The provided issue ID parameter (such as id, issueId, or parentId) does not correspond to an existing issue.",
};

// New: the fixture-backed test below can't show that the fixture answers like Composio. This replays what Composio said.
test("composio's recorded answers identify a project key and start one sign-in", async () => {
  const sent = [];
  const gateway = composio("ak_1", async (url, { method, body }) => {
    const path = new URL(url).pathname.replace("/api/v3.1", "");
    sent.push(`${method} ${path}`);
    if (path === "/files/upload/request") return Response.json(live.uploadRequest);
    if (path === "/auth_configs" && method === "GET") return Response.json(live.authConfigs);
    if (path === "/connected_accounts/link") {
      assert.equal(JSON.parse(body).auth_config_id, "ac_Linear1");
      return Response.json(live.link, { status: 201 });
    }
    if (path === "/connected_accounts/ca_Linear1") return Response.json(live.pendingAccount);
    return Response.json(live.sessionInfo, { status: 403 });
  });
  assert.deepEqual(await gateway.identify(), { id: "pr_Project1", name: "pr_Project1" });
  assert.deepEqual(await gateway.connect(gatewayServices.linear, "convoy:1", "https://app.test/back"), {
    accountId: "ca_Linear1",
    url: "https://connect.composio.dev/link/lk_1",
  });
  assert.equal((await gateway.signIn(gatewayServices.linear, "ca_Linear1")).status, "unfinished");
  assert.equal(sent.includes("POST /auth_configs"), false);
  // Composio documents this shorter path. A path without exactly one project identifies nobody.
  for (const [key, id] of [
    ["projects/pr_1a2b/requests/slack/file.txt", "pr_1a2b"],
    ["project_scope/ok_Org1/files/abc123.txt", null],
    ["project_scope/pr_a/pr_b/files/abc123.txt", null],
    ["project_scope/ok_Org1/files/pr_abc.txt", null],
  ])
    assert.equal((await composio("ak_1", async () => Response.json({ key })).identify())?.id ?? null, id);
  await assert.rejects(composio("ak_1", async () => Response.json({})).identify(), (error) => error.reason === "rejected");
});

const read = (gateway, id, binding, grant, input) => {
  const service = gatewayService(id.split(".")[0]);
  return gateway.read(service, gatewayOperation(service, id), binding, grant, input);
};
const team = { identityId: "org_acme", resourceId: "team_eng" };

// New: the recorded sign-in test above runs no tool. This replays what the Linear reads got from a connected account.
test("composio's recorded Linear answers give the workspace, the reads and a missing issue", async () => {
  const binding = { accountId: "ca_Linear1", userId: "convoy:1" };
  const answered = (body) => composio("ak_1", async () => Response.json(body));
  const { linear } = gatewayServices;
  assert.equal((await answered({ ...live.pendingAccount, status: "ACTIVE" }).signIn(linear, "ca_Linear1")).status, "ready");
  const named = { organization: { id: "org_acme", name: "Example" }, teams: { nodes: [{ id: "team_eng", name: "Engineering" }] } };
  assert.deepEqual(await answered(live.linear(named)).workspace(linear, binding), {
    identity: { id: "org_acme", name: "Example" },
    resources: [{ id: "team_eng", name: "Engineering" }],
  });
  const summary = {
    id: "ENG-1",
    title: "Made-up issue",
    state: "Backlog",
    assignee: "Sam Example",
    priority: "Medium",
    url: live.linearIssue.url,
    updatedAt: live.linearIssue.updatedAt,
  };
  const listed = live.linear({ team: { id: "team_eng", issues: { nodes: [live.linearIssue] } } });
  assert.deepEqual(await read(answered(listed), "linear.list_issues", binding, team, {}), { issues: [summary] });
  const get = (body) => read(answered(body), "linear.get_issue", binding, team, { issue: "ENG-1" });
  assert.deepEqual(await get(live.linear({ issue: { ...live.linearIssue, description: "" } })), { issue: { ...summary, description: "" } });
  const refused = (error) => get({ data: { message: error, status_code: 200 }, successful: false, error, log_id: "log_1" });
  assert.equal(await refused(live.linearMissing), null);
  // Something else is missing, or something else failed too.
  for (const error of [
    live.linearMissing.replace("Path: issue |", "Path: issue.assignee |"),
    live.linearMissing.replace("not found: Issue", "not found: Issue Label"),
    `${live.linearMissing} Message: Forbidden | Code: FORBIDDEN | Path: issue`,
    `Message: Forbidden | Code: FORBIDDEN | Path: issue | Details: ${live.linearMissing}`,
  ])
    await assert.rejects(refused(error), (thrown) => thrown.reason === "rejected");
});

// New: the closest test, the in-memory host, never leaves the process and has no uncertain outcome.
test("composio tells a refused request from an uncertain one and never repeats it", async () => {
  const binding = { accountId: "ca_acme_1", userId: "convoy:1" };
  const answers = [
    [() => new Response("{}", { status: 401 }), "credential"],
    [() => new Response("{}", { status: 429 }), "rejected"],
    [() => new Response("{}", { status: 503 }), "uncertain"],
    [() => new Response("not json"), "uncertain"],
    [() => Promise.reject(new TypeError("fetch failed")), "uncertain"],
    [() => Response.json({ successful: true, data: null }), "rejected"],
    [() => Response.json({ successful: false, error: "Linear token revoked", data: {} }), "rejected"],
    [() => Response.json({ successful: false, error: "Entity not found: Issue", data: {} }), null],
    [() => Response.json({ successful: true, data: JSON.stringify({ data: { issue: null } }) }), null],
    [() => Response.json({ successful: true, data: "not json" }), "rejected"],
    [() => Response.json({ successful: true, data: { issue: { team: { id: "team_des" }, title: 1 } } }), null],
    [() => Response.json({ successful: true, data: { issue: { team: {}, title: 1 } } }), "rejected"],
    [() => Response.json({ successful: true, data: {} }), "rejected"],
    [() => Response.json({ successful: true, data: { errors: [{ message: "Rate limited" }], data: { issue: null } } }), "rejected"],
    [() => Response.json({ successful: true, data: { errors: [{ message: "Entity not found: Issue", path: ["issue"] }], data: null } }), null],
    // Something else is missing, so it can't pass for a missing issue.
    [() => Response.json({ successful: false, error: "Entity not found: Connected Account", data: {} }), "rejected"],
    [() => Response.json({ successful: false, error: "Entity not found: Issue Label", data: {} }), "rejected"],
    [() => Response.json({ successful: false, error: "Forbidden. Entity not found: Issue", data: {} }), "rejected"],
    [() => Response.json({ successful: false, error: "Entity not found: Issue - Could not find referenced Issue.", data: {} }), null],
    [() => Response.json({ successful: true, data: { errors: [{ message: "Forbidden", extensions: { cause: "Entity not found: Issue" } }] } }), "rejected"],
    [() => Response.json({ successful: true, data: { errors: [{ message: "Entity not found: User", path: ["issue", "assignee"] }] } }), "rejected"],
  ];
  for (const [answer, reason] of answers) {
    let calls = 0;
    const answered = read(composio("secret-key", async () => (calls++, answer())), "linear.get_issue", binding, team, { issue: "ENG-1" });
    if (reason) await assert.rejects(answered, (error) => error.reason === reason && !error.message.includes("secret-key"));
    else assert.equal(await answered, null);
    assert.equal(calls, 1);
  }
  // Why an event can't be turned on is for a person, so it's one short line. A page of a proxy isn't a reason.
  const turnOn = (status, body) => composio("secret-key", async () => new Response(body, { status })).turnOn({ slug: "ORB", version: "1", service: "zorb" }, binding, {}, "https://app.test");
  const refusal = (status, body) => turnOn(status, body).then(() => assert.fail(), ({ reason, said, isBusy }) => [reason, said, isBusy]);
  const why = (message) => JSON.stringify({ error: { message, slug: "Trigger_Invalid", status: 400 } });
  assert.deepEqual(await refusal(400, why(" Board not\n  found. ")), ["rejected", "Board not found.", false]);
  assert.deepEqual(await refusal(400, why("x".repeat(400))), ["rejected", `${"x".repeat(299)}…`, false]);
  assert.deepEqual(await refusal(422, "<html>Bad gateway</html>"), ["rejected", null, false]);
  assert.deepEqual(await refusal(429, why("Slow down")), ["rejected", "Slow down", true]);
  assert.deepEqual(await turnOn(404, why("No such account")), { said: "No such account" });
});

// New: the closest test covers the reference account, which has no gateway account around it.
test("each service signs in with its read scopes only and reads only the granted resource", async () => {
  for (const [id, { scopes, account, resources, granted, foreign }] of Object.entries({
    linear: {
      scopes: "read",
      account: "acme workspace",
      resources: ["Engineering", "Design"],
      granted: "ENG-1",
      foreign: ["DES-1", "NOPE-1"],
    },
    sentry: {
      scopes: "org:read,event:read",
      account: "acme organization",
      resources: ["web", "api"],
      granted: "WEB-1",
      foreign: ["API-1", "NOPE-1"],
    },
  })) {
    const service = gatewayService(id);
    const sent = [];
    const gateway = composio("demo_acme_1", (url, init) => (sent.push([url, init]), composioFixture(url, init)));
    assert.deepEqual(await gateway.identify(), { id: "pr_acme", name: "pr_acme" });
    const { accountId } = await gateway.connect(service, "convoy:1", "https://app.test/back");
    // It reuses the config an earlier sign-in left.
    assert.equal(sent.some(([url, { method }]) => method === "POST" && url.endsWith("/auth_configs")), false);
    assert.deepEqual(await gateway.signIn(service, accountId), { status: "ready", scopes: scopes.split(",") });
    const binding = { accountId, userId: "convoy:1" };
    const { identity, resources: found } = await gateway.workspace(service, binding);
    assert.deepEqual([identity.name, found.map((item) => item.name)], [account, resources]);
    const grant = { identityId: identity.id, resourceId: found[0].id };
    assert.equal((await read(gateway, `${id}.get_issue`, binding, grant, { issue: granted })).issue.id, granted);
    for (const issue of foreign) assert.equal(await read(gateway, `${id}.get_issue`, binding, grant, { issue }), null);
    const { issues } = await read(gateway, `${id}.list_issues`, binding, grant, {});
    assert.deepEqual(issues.map((issue) => issue.id), [granted, granted.replace("1", "2")]);
    await assert.rejects(composio("demo_other_1", composioFixture).signIn(service, accountId), (error) => error.reason === "rejected");

    const answer = (body) => composio("k", async () => Response.json(body));
    const wanted = scopes.split(",");
    for (const [change, expected] of [
      [{ requested_scopes: wanted }, "ready"],
      [{ requested_scopes: [...wanted].reverse() }, "ready"],
      [{ requested_scopes: [...wanted, "write"] }, "mismatch"],
      [{ requested_scopes: wanted.slice(1) }, "mismatch"],
      [{ requested_scopes: ["write", ...wanted.slice(1)] }, "mismatch"],
      [{ requested_scopes: wanted.map((scope) => [scope]) }, "mismatch"],
      ...(wanted.length > 1 ? [[{ requested_scopes: [[...wanted].sort().join()] }, "mismatch"]] : []),
      [{}, "mismatch"],
      [{ status: "INITIATED" }, "unfinished"],
      [{ toolkit: { slug: "gmail" }, requested_scopes: wanted }, "unfinished"],
    ])
      assert.equal((await answer({ status: "ACTIVE", toolkit: { slug: id }, ...change }).signIn(service, "ca_1")).status, expected);
    const [recorded] = live.authConfigs.items.filter((item) => item.toolkit.slug === id);
    for (const [items, expected] of [
      [[recorded], recorded.id],
      [[{ ...recorded, credentials: { scopes: [...wanted].reverse() } }], recorded.id],
      [[{ ...recorded, credentials: { scopes: [...wanted, "write"] } }]],
      [[{ ...recorded, credentials: { scopes: wanted.slice(1) } }]],
      [[{ ...recorded, is_composio_managed: false }]],
      [[{ ...recorded, status: "DISABLED" }]],
      [[{ ...recorded, name: "Convoy read-only (mine)" }]],
      [[{ ...recorded, credentials: undefined }]],
      [[]],
    ]) {
      let used, created;
      await composio("demo_acme_1", (url, init) => {
        if (init.method === "GET") return Response.json({ ...live.authConfigs, items });
        const body = JSON.parse(init.body);
        used = body.auth_config_id ?? used;
        created = body.auth_config ?? created;
        return composioFixture(url, init);
      }).connect(service, "convoy:1", "https://app.test/back");
      assert.equal(used, expected ?? `ac_acme_new_${id}`);
      assert.equal(created?.credentials.scopes, expected ? undefined : scopes);
    }
    assert.throws(() => gatewayOperation(service, `${id}.list_issues`).parse({ team: "all" }), /no input/);
    for (const input of [undefined, {}, { issue: "mutation { x }" }, { issue: `${granted}\n` }, { issue: "../projects" }])
      assert.throws(() => gatewayOperation(service, `${id}.get_issue`).parse(input), /Pass the issue ID/);
  }
});

// New: the sign-in test above reads the fixture's well-formed answers; these are the ones a filter or a wrapper gets wrong.
test("a list never passes on another resource's issues, and only a reviewed operation exists", async () => {
  const binding = { accountId: "ca_1", userId: "convoy:1" };
  const site = { identityId: "o1", resourceId: "101" };
  const row = { shortId: "WEB-1", title: "Broken", project: { id: "101" }, count: "7" };
  const answered = (data) => composio("k", async () => Response.json({ successful: true, data }));
  for (const data of [[row], { data: [row] }, { response_data: [row] }, JSON.stringify({ data: [row] })]) {
    const { issues } = await read(answered(data), "sentry.list_issues", binding, site, {});
    assert.deepEqual([issues.length, issues[0].id, issues[0].events, issues[0].users], [1, "WEB-1", 7, null]);
  }
  // Sentry leaves the short ID out of some issues. Whatever the list calls an issue has to open it.
  const longest = `${"a".repeat(100)}-4V`;
  const { issues } = await read(answered([row, { ...row, shortId: null, id: "78539" }, { ...row, shortId: longest }]), "sentry.list_issues", binding, site, {});
  assert.deepEqual(issues.map((issue) => issue.id), ["WEB-1", "78539", longest]);
  for (const { id } of issues) assert.deepEqual(gatewayOperation(gatewayServices.sentry, "sentry.get_issue").parse({ issue: id }), { issue: id });
  const numbered = await read(answered({ ...row, shortId: undefined, id: "78539" }), "sentry.get_issue", binding, site, { issue: "78539" });
  assert.equal(numbered.issue.id, "78539");
  for (const data of [[row, { ...row, project: { id: "102" } }], [{ ...row, project: undefined }], { detail: "nope" }])
    await assert.rejects(read(answered(data), "sentry.list_issues", binding, site, {}), (error) => error.reason === "rejected");
  await assert.rejects(read(answered({ data: { team: { id: "team_des", issues: { nodes: [] } } } }), "linear.list_issues", binding, team, {}));
  const linked = (id) => ({ identifier: "ENG-1", title: "Broken", team: id && { id } });
  const listed = (...nodes) => read(answered({ data: { team: { id: "team_eng", issues: { nodes } } } }), "linear.list_issues", binding, team, {});
  assert.equal((await listed(linked("team_eng"))).issues.length, 1);
  for (const id of ["team_des", undefined])
    await assert.rejects(listed(linked("team_eng"), linked(id)), (error) => error.reason === "rejected");
  // Every state type Linear closes an issue with.
  let query;
  const asked = composio("demo_acme_1", (url, init) => ((query = JSON.parse(init.body).arguments.query_or_mutation), composioFixture(url, init)));
  await read(asked, "linear.list_issues", { ...binding, accountId: "ca_acme_linear_1" }, team, {});
  assert.match(query, /nin: \["completed", "canceled", "duplicate"\]/);
  // A sign-in that reaches several organizations isn't the one Convoy reviewed.
  await assert.rejects(answered([{ id: "o1", name: "A" }, { id: "o2", name: "B" }]).workspace(gatewayServices.sentry, binding));
  const refused = composio("k", async () => Response.json({ successful: false, error: "You do not have permission", data: {} }));
  await assert.rejects(read(refused, "sentry.get_issue", binding, site, { issue: "WEB-1" }), (error) => error.reason === "rejected");
  const forbidden = composio("k", async () => Response.json({ successful: false, error: "Forbidden. The requested resource does not exist", data: {} }));
  await assert.rejects(read(forbidden, "sentry.get_issue", binding, site, { issue: "WEB-1" }), (error) => error.reason === "rejected");
  for (const id of ["constructor", "github", "__proto__"]) assert.equal(gatewayService(id), null);
  for (const id of ["linear.create_issue", "toString"]) assert.equal(gatewayOperation(gatewayServices.linear, id), null);
});

// New: the tests above cover reads written for one service, which never look at Composio's marks, versions or scopes.
test("the catalog offers only services a project can connect, and says what each tool does", async () => {
  const gateway = composio("demo_acme_1", composioFixture);
  const row = (slug, change = {}) => ({ slug, name: slug, meta: { categories: [{ name: "crm" }] }, composio_managed_auth_schemes: ["OAUTH2"], ...change });
  const pages = [[row("salesforce"), row("github"), row("google_maps"), row("composio", { no_auth: true })], [row("keyed", { composio_managed_auth_schemes: [] }), row("open", { composio_managed_auth_schemes: [], no_auth: true, meta: {} })]];
  const paged = composio("k", async (url) => Response.json(new URL(url).searchParams.get("cursor") ? { items: pages[1], next_cursor: null } : { items: pages[0], next_cursor: "2" }));
  assert.deepEqual((await paged.catalog()).map(({ slug, category, signIn }) => [slug, category, signIn]), [["salesforce", "Sales & support", true], ["open", "Other", false]]);

  assert.deepEqual((await gateway.offered("notion", "20261201_00", [])).map(({ slug, effect }) => [slug, effect]), [
    ["NOTION_SEARCH_PAGES", "read"],
    ["NOTION_GET_PAGE", "read"],
    ["NOTION_CREATE_PAGE", "write"],
    ["NOTION_EMPTY_TRASH", "destructive"],
  ]);
  // No mark at all says nothing about what a tool does, and a second mark can contradict the first.
  for (const [tags, effect] of [[[], "write"], [["openWorldHint"], "write"], [["readOnlyHint", "updateHint"], "write"], [["deleteHint", "updateHint"], "destructive"], [["readOnlyHint", "idempotentHint"], "read"]])
    assert.equal(toolEffect(tags), effect, tags.join());
  assert.deepEqual(await gateway.offered("notion", "20200101_00", []), []);
  // An answer for another version than the one asked for is no answer.
  const ignoring = composio("k", async () => Response.json({ items: [{ slug: "A_B", version: "2", tags: ["readOnlyHint"] }] }));
  await assert.rejects(ignoring.offered("a", "1", []), (error) => error.reason === "rejected");
  // Turning a tool on compares two versions, so each list and the version itself have to be about what was asked.
  const versions = (toolkit, newest) =>
    composio("k", async (url) => {
      if (url.includes("/toolkits/")) return Response.json({ slug: toolkit, meta: { version: "2" } });
      const items = url.includes("toolkit_versions=1") ? [["1", "A_ONE"], ["1", "A_TWO"], ["1", "A_PAID"], ["1", "A_LOST"]] : newest;
      return Response.json({ items: items.map(([version, slug]) => ({ slug, version, tags: [version === "2" && slug === "A_LOST" ? "destructiveHint" : "readOnlyHint", ...(version === "2" && slug === "A_PAID" ? ["paid"] : [])] })) });
    }).usable("a", "1", []);
  const { latest, tools, refusal } = await versions("a", [["2", "A_ONE"], ["2", "A_PAID"], ["2", "A_LOST"]]);
  assert.deepEqual([latest, tools.map(({ slug, effect }) => [slug, effect])], ["2", [["A_ONE", "read"], ["A_LOST", "destructive"]]]);
  assert.deepEqual(["A_ONE", "A_TWO", "A_PAID", "A_NEVER"].map(refusal), [null, "gone", "paid", "gone"]);
  await assert.rejects(versions("a", [["1", "A_ONE"]]), (error) => error.reason === "rejected");
  await assert.rejects(versions("b", [["2", "A_ONE"]]), (error) => error.reason === "rejected");
  // A read that this sign-in has no scope for would only fail.
  assert.deepEqual((await gateway.offered("typeform", "20261201_00", ["forms:read"])).map((tool) => tool.slug), ["TYPEFORM_GET_FORM"]);

  // Composio nests what a tool needs, and some of it applies to certain inputs only.
  const needing = async (scope_requirements, ...scopes) => {
    const tools = { items: [{ slug: "A_B", version: "1", tags: ["readOnlyHint"], scope_requirements }] };
    return (await composio("k", async () => Response.json(tools)).offered("a", "1", scopes)).length === 1;
  };
  const either = { all_of: ["base", { any_of: ["x", { all_of: ["y", "z"] }] }, { any_of: ["rare"], when: { "param.id": ["1"] } }] };
  assert.deepEqual([await needing(either, "base", "x"), await needing(either, "base", "y", "z"), await needing(either, "base", "y"), await needing(either, "x")], [true, true, false, false]);

  const version = "20261201_00";
  for (const outside of ["github", "nowhere"]) assert.equal(await gateway.plan(outside), null);
  assert.deepEqual(await gateway.plan("hackernews"), { name: "Hacker News", signIn: false, version, scopes: null, extra: [], readOnly: true, tools: 1, allTools: 1, writes: 0 });
  assert.deepEqual(await gateway.plan("notion"), { name: "Notion", signIn: true, version, scopes: null, extra: [], readOnly: false, tools: 2, allTools: 2, writes: 2 });
  assert.deepEqual(await gateway.plan("typeform"), { name: "Typeform", signIn: true, version, scopes: ["forms:read", "offline"], extra: [], readOnly: true, tools: 1, allTools: 2, writes: 1 });
  // The sign-in with write access is a separate request, never a silent one.
  assert.deepEqual(await gateway.plan("typeform", true), { name: "Typeform", signIn: true, version, scopes: null, extra: [], readOnly: false, tools: 2, allTools: 2, writes: 1 });
  // Without its managed sign-in in the answer, nothing says that this one only reads.
  const silent = composio("k", async (url, init) => {
    const answer = await composioFixture(url, { ...init, headers: { "x-api-key": "demo_acme_1" } });
    return url.includes("/toolkits/") ? Response.json({ ...(await answer.json()), composio_managed_auth: undefined }) : answer;
  });
  assert.deepEqual(await silent.plan("typeform").then(({ signIn, readOnly, scopes }) => [signIn, readOnly, scopes]), [true, false, null]);
  // Scopes Composio always adds count as asked for.
  const extra = composio("k", async (url, init) => {
    const answer = await composioFixture(url, { ...init, headers: { "x-api-key": "demo_acme_1" } });
    if (!url.includes("/toolkits/")) return answer;
    const fields = { auth_config_creation: { optional: [{ name: "optional_scopes", default: "forms.read automation" }] } };
    return Response.json({ ...(await answer.json()), auth_config_details: [{ fields }] });
  });
  assert.deepEqual(await extra.plan("typeform"), { name: "Typeform", signIn: true, version, scopes: ["forms:read", "offline"], extra: ["forms.read", "automation"], readOnly: false, tools: 1, allTools: 2, writes: 1 });
  for (const scope of ["read:jira-work", "https://www.googleapis.com/auth/contacts.readonly", "channels:history", "User.Read", "read_orders", "offline_access"]) assert.equal(isReadScope(scope), true, scope);
  for (const scope of ["task:read-write", "Files.ReadWrite", "https://mail.google.com/", "repo", "admin:compliance:read", "bread"]) assert.equal(isReadScope(scope), false, scope);
});

// New: the closest test, above, only lists tools; this one is about the moment one runs.
test("a tool runs only while Composio marks it as a free read, or with a person's approval, at the pinned version", async () => {
  const version = "20261201_00";
  const slug = "NOTION_GET_PAGE";
  const tool = { slug, name: "Get page", version, tags: ["readOnlyHint"], input_parameters: {} };
  /** Answers for the pinned version and for the newest one. */
  const marks = (pinned, newest = pinned, options) =>
    composio("k", async (url) => {
      const answer = url.includes("version=") ? pinned : newest;
      return typeof answer === "number" ? new Response("{}", { status: answer }) : Response.json({ ...tool, ...answer });
    }).runnable(slug, version, options);
  assert.equal((await marks({})).slug, slug);
  // With write access the worse of the two versions counts, and a price or a missing tool still stops it.
  const write = { write: true };
  assert.equal((await marks({ tags: ["createHint"] }, undefined, write)).effect, "write");
  assert.equal((await marks({ tags: ["createHint"] }, { tags: ["destructiveHint"] }, write)).effect, "destructive");
  assert.equal((await marks({ tags: [] }, {}, write)).effect, "write");
  await assert.rejects(marks({ tags: ["createHint", "paid"] }, undefined, write), (error) => error.reason === "paid");
  await assert.rejects(marks({ tags: ["createHint"] }, 404, write), (error) => error.reason === "gone");
  for (const [pinned, newest, reason] of [
    [{ tags: [] }, {}, "unmarked"],
    [{}, { tags: ["updateHint"] }, "unmarked"],
    [{}, { tags: ["readOnlyHint", "destructiveHint"] }, "unmarked"],
    [{ tags: ["readOnlyHint", "paid"] }, {}, "paid"],
    [{}, { instant: { supported: true } }, "paid"],
    [404, {}, "gone"],
    [{}, 404, "gone"],
    [{ version: "20261220_00" }, {}, "gone"],
    [{ slug: "NOTION_DELETE_PAGE" }, {}, "gone"],
    [{}, { slug: "NOTION_SEARCH_PAGES" }, "gone"],
    // Answers recorded on 27 December 2026. Composio has no single field for a price.
    [{ ...live.paidTool, slug, version }, {}, "paid"],
    [{}, { ...live.instantTool, slug }, "paid"],
    [503, {}, "unchecked"],
    [{}, 503, "unchecked"],
    [401, {}, "credential"],
  ])
    await assert.rejects(marks(pinned, newest), (error) => error.reason === reason, reason);

  const sent = [];
  const gateway = composio("demo_acme_1", (url, init) => (sent.push(JSON.parse(init.body ?? "{}")), composioFixture(url, init)));
  const { data } = await gateway.run({ slug: "HACKERNEWS_GET_USER", version }, { userId: "convoy:1" }, { query: "pg", limit: 2 });
  assert.deepEqual(data.arguments, { query: "pg", limit: 2 });
  assert.deepEqual(Object.keys(sent[0]).sort(), ["arguments", "user_id", "version"]);
  // An answer that doesn't say whether the tool ran leaves that open.
  for (const answer of [[], {}, { successful: "yes" }])
    await assert.rejects(composio("k", async () => Response.json(answer)).run({ slug, version }, { userId: "convoy:1" }, {}), (error) => error.reason === "uncertain");
  // A tool's answer has a lower limit than a list of tools: agents get 60,000 characters of it.
  const long = composio("k", async () => Response.json({ successful: true, data: "x".repeat(2_500_000) }));
  await assert.rejects(long.run({ slug, version }, { userId: "convoy:1" }, {}), (error) => error.reason === "large");
  const longList = composio("k", async () => Response.json({ items: [{ slug: "A_B", version: "1", tags: ["readOnlyHint"], description: "x".repeat(2_500_000) }] }));
  assert.equal((await longList.offered("a", "1", [])).length, 1);
  const huge = composio("k", async () => new Response(new ReadableStream({ pull: (stream) => stream.enqueue(new Uint8Array(4_000_000)) })));
  await assert.rejects(huge.offered("a", "1", []), (error) => error.reason === "large");
});

// Closest: "the catalog offers only services a project can connect…", for services and tools. Events have a list, marks and names of their own.
test("a service's events come from the catalog alone, also for a service that Convoy never heard of", async () => {
  const type = (slug, name, fields = {}) => ({ slug: `ZORB_${slug}`, name, description: "Triggers when it happens. Use `ZORB_LIST_ORBS` to find one.", type: "webhook", version: "1", config: {}, requires_webhook_endpoint_setup: false, ...fields });
  const config = (properties, required = []) => ({ config: { type: "object", properties, required } });
  const items = [
    type("ORB_FOUND", "Orb Found In Zorb API Trigger", config({
      limit: { type: "integer", title: "Page Limit", default: 5 },
      orb_id: { type: "string", title: "Orb Id", description: "The orb. Use ZORB_LIST_ORBS to find it." },
      interval: { type: "number", deprecated: true },
      colour: { type: "string", title: "Colour", enum: ["red", "blue"] },
      filters: { type: "array", items: { type: "object" } },
      loud: { type: "boolean", title: "Loud" },
    }, ["orb_id"])),
    type("ORB_LOST", "Orb Lost", { type: "poll" }),
    type("OWN_APP", "Own App", { requires_webhook_endpoint_setup: true }),
    type("OLD", "Old", { description: "DEPRECATED: use another." }),
    type("KEYS", "Keys", config({ access_tokens: { type: "array", items: { type: "string" } } })),
    ...["developer_api_key", "developer_key", "accessKey", "private_key"].map((name) => type(name, "Keyed", config({ [name]: { type: "string" } }))),
    type("PROJECT", "Project", config({ project_key: { type: "string", title: "Project Key" } })),
    type("ODD", "Odd", config({ ranges: { type: "array", items: { type: "object" } } }, ["ranges"])),
    type("TOKENS", "Tokens", config({ include_token: { type: "boolean", title: "Include Token" } })),
    type("ORB_MARKED_LOST", "Orb Marked No-Show", config({
      hunters: { type: "array", items: { type: "string", enum: ["me", "my_team"] }, title: "Hunters" }, parts: { type: "array", items: { type: "string" }, default: ["Rim", "Core"], title: "Parts" },
    }, ["hunters"])),
  ];
  const client = composio("key", async (url) => Response.json({ items: url.includes("/triggers_types?toolkit_slugs=zorb&") ? items : [] }));
  const { events } = await client.events({ slug: "zorb", name: "Zorb Orbs" });
  assert.deepEqual(events.map(({ slug, name, timer }) => [slug, name, timer]), [["ZORB_ORB_FOUND", "Orb found in Zorb API", false], ["ZORB_ORB_LOST", "Orb lost", true], ["ZORB_PROJECT", "Project", false], ["ZORB_TOKENS", "Tokens", false], ["ZORB_ORB_MARKED_LOST", "Orb marked no-show", false]]);
  assert.equal(events[0].description, "Triggers when it happens.");
  assert.deepEqual(events[0].settings.map(({ name, label, kind, required, default: preset }) => [name, label, kind, required, preset]), [
    ["orb_id", "Orb", "text", true, null], ["limit", "Page limit", "integer", false, "5"], ["colour", "Colour", "choice", false, null], ["loud", "Loud", "boolean", false, null],
  ]);
  assert.equal(events[0].settings[0].description, "The orb.");
  assert.equal(readsOutsiders("zorb"), true);
  assert.equal(readsOutsiders("linear"), false);
  // Customers write issues and comments in Jira, and anyone with the link fills in a form of the others.
  for (const service of ["jira", "airtable", "asana", "clickup", "monday"]) assert.equal(readsOutsiders(service), true, service);

  assert.deepEqual(checkSettings("zorb", events[0], { orb_id: " o1 ", loud: "true", limit: "7", colour: "" }), { settings: { limit: 7, loud: true, orb_id: "o1" } });
  for (const [given, problem] of [[{}, "Orb is required"], [{ orb_id: "1", nope: 1 }, 'no setting "nope"'], [{ orb_id: "1", limit: "1.5" }, "whole number"], [{ orb_id: "1", colour: "pink" }, "red, blue"], [{ orb_id: "1", loud: "loud" }, "true or false"], [{ orb_id: "1", limit: [] }, "one value"], [{ orb_id: ["1"] }, "one value"], [{ orb_id: "1", limit: "9007199254740993" }, "whole number"]])
    assert.ok(checkSettings("zorb", events[0], given).problem.includes(problem), problem);

  // Several values, in one order, so two automations with the same ones share the event. The CLI sends them as one text.
  const marked = events.at(-1);
  assert.deepEqual(marked.settings.map(({ name, kind, many, options, default: preset }) => [name, kind, many, options, preset]), [["hunters", "choice", true, ["me", "my_team"], null], ["parts", "text", true, [], "Rim, Core"]]);
  assert.deepEqual(checkSettings("zorb", marked, { hunters: ["my_team", "me", "me"], parts: " Rim,, Core " }), { settings: { hunters: ["me", "my_team"], parts: ["Core", "Rim"] } });
  assert.deepEqual(checkSettings("zorb", marked, { hunters: "me", parts: [] }), { settings: { hunters: ["me"] } });
  for (const [given, problem] of [[{ hunters: [" "] }, "Hunters is required"], [{ hunters: ["you"] }, "me, my_team"], [{ hunters: ["me", 1] }, "texts"], [{ hunters: "me", parts: ["x".repeat(300), "y".repeat(300)] }, "500 characters"]])
    assert.ok(checkSettings("zorb", marked, given).problem?.includes(problem), problem);

  // A link counts as the ID in it. Without a clear one the person has to give it.
  const link = "https://trello.com/b/TsEwXyZa/plan";
  const board = (name) => ({ settings: [{ ...events[0].settings[0], name, label: "Board" }] });
  assert.deepEqual(checkSettings("trello", board("board_id"), { board_id: link }), { settings: { board_id: "TsEwXyZa" } });
  assert.equal(checkSettings("zorb", board("board_id"), { board_id: link }).problem, "Board needs its ID. This link doesn’t show clearly which one that is.");
  assert.deepEqual(checkSettings("trello", board("board_uri"), { board_uri: link }), { settings: { board_uri: link } });

  // The extras only add to what the catalog says. "Team" is what a person calls it.
  const { events: linear } = await composio("demo_acme_1", composioFixture).events({ slug: "linear", name: "Linear" });
  assert.deepEqual(linear.map(({ slug, name, settings }) => [slug, name, settings[0].label, settings[0].listed]), [["LINEAR_PRIVATE_TEAM_ISSUE_CREATED", "Issue created", "Team", true]]);
  assert.deepEqual(linear[0].fields.filter(({ kind }) => !["id", "link", "time"].includes(kind)).map(({ label, kind, listed }) => [label, kind, listed]), [
    ["Title", "text", false], ["Description", "text", false], ["Labels", "list", true], ["State", "name", true], ["Priority", "name", false], ["Assignee", "name", true], ["Project", "name", true],
  ]);
  // An entry that explains why an event is missing is only useful with its reason.
  for (const { leftOut } of Object.values(eventExtras)) for (const reason of Object.values(leftOut ?? {})) assert.ok(reason.length > 20);
});

// Closest: the test above, for a setting's own words. Which of the service's tools lists its values takes tools too.
test("a setting that takes an ID gets the service's own tool that lists what it can be", async () => {
  const id = { type: "string" };
  const rows = (properties) => ({ type: "object", properties: { data: { type: "object", properties: { rows: { type: "array", items: { type: "object", properties } } } } } });
  const tool = (slug, required = [], fields = {}, properties = {}) => ({
    slug: `ZORB_${slug}`, name: slug, description: "", version: "1", tags: ["readOnlyHint"], output_parameters: rows({ id, name: id }),
    input_parameters: { type: "object", required, properties: { ...Object.fromEntries(required.map((name) => [name, id])), ...properties } }, ...fields,
  });
  const event = (properties, required) => ({ slug: "ZORB_IT", name: "It", description: "", type: "webhook", version: "1", config: { type: "object", properties: Object.fromEntries(properties.map((name) => [name, id])), required }, requires_webhook_endpoint_setup: false });
  const read = async (tools, properties, required = properties) => {
    const asked = [];
    const client = composio("key", async (url) => (asked.push(url.split("?")[0].split("/").at(-1)), Response.json({ items: url.includes("/tools?") ? tools : [event(properties, required)] })));
    const { events: [{ settings }], isWhole } = await client.events({ slug: "zorb", name: "Zorb" });
    return { asked, isWhole, lists: Object.fromEntries(settings.map(({ name, listTool }) => [name, listTool])) };
  };

  // By name, whatever else the service has. The largest page is asked for, and no more than 250.
  const { lists, asked } = await read([
    tool("LIST_ORBS", [], {}, { page_size: { type: "integer", maximum: 1000 }, cursor: id }),
    tool("LIST_ARCHIVED_ORBS"), tool("GET_ORB", ["orb_id"]), tool("DELETE_ORBS", [], { tags: ["destructiveHint"] }), tool("SEARCH_ORBS_BY_RED_GLOW_LEVEL"), tool("LIST_STORE_ORBS", ["store_id"]),
    tool("GET_ORBS_RINGS_BY_ID_ORB", ["idOrb"], {}, { page: { type: "integer", maximum: 900 }, limit: { type: "integer" }, count: { type: "boolean" } }), tool("LIST_ALL_RINGS"),
    tool("LIST_USERS_CATEGORIES", ["userId"], { description: "Lists them. Pass 'me' for your own." }),
  ], ["orb_id", "fromRingId", "category_gid", "sky_id", "glow"]);
  assert.deepEqual(asked, ["triggers_types", "tools"]);
  assert.deepEqual(lists, {
    orb_id: { tool: "ZORB_LIST_ORBS", inputs: [{ name: "page_size", value: 250 }] },
    // Those of the chosen orb, before all of them.
    fromRingId: { tool: "ZORB_GET_ORBS_RINGS_BY_ID_ORB", inputs: [{ name: "idOrb", setting: "orb_id" }, { name: "limit", value: 100 }] },
    category_gid: { tool: "ZORB_LIST_USERS_CATEGORIES", inputs: [{ name: "userId", value: "me" }] },
    sky_id: undefined, glow: undefined,
  });
  // A word after the noun makes it about something else, and equal tools don't depend on Composio's order.
  for (const slug of ["LIST_ORBS_SETTINGS", "LIST_ORBS_MEMBERS", "LIST_ORBS_USERS", "GET_RINGS_ORBS_STICKERS_BY_ID_RING"]) assert.equal((await read([tool(slug, slug.endsWith("RING") ? ["ring_id"] : [])], ["orb_id", "ring_id"])).lists.orb_id, undefined, slug);
  for (const order of [["FIND_ORBS", "LIST_ORBS"], ["LIST_ORBS", "FIND_ORBS"]]) assert.equal((await read(order.map((slug) => tool(slug)), ["orb_id"])).lists.orb_id.tool, "ZORB_FIND_ORBS");
  // Settings that wait for each other could never be filled in, so their IDs are typed.
  assert.deepEqual((await read([tool("LIST_ORBS", ["ring_id"]), tool("LIST_RINGS", ["orb_id"])], ["orb_id", "ring_id"])).lists, { orb_id: undefined, ring_id: undefined });
  // Only a required setting surely has a value.
  assert.deepEqual((await read([tool("LIST_RINGS", ["orb_id"])], ["orb_id", "ring_id"], ["ring_id"])).lists.ring_id, undefined);
  // One that can't run, needs something it doesn't declare, or answers with something else.
  for (const fields of [{ tags: [] }, { is_deprecated: true }, { tags: ["readOnlyHint", "paid"] }, { description: "Filtered by team or sky (one required)." }, { output_parameters: rows({ objectId: id }) }, { output_parameters: { type: "object", properties: { id } } }])
    assert.equal((await read([tool("LIST_ORBS", [], fields)], ["orb_id"])).lists.orb_id, undefined, JSON.stringify(fields));
  // Nothing says what it answers, so it may be the one.
  for (const output_parameters of [undefined, { type: "object", properties: { data: { type: "object" } } }]) assert.ok((await read([tool("LIST_ORBS", [], { output_parameters })], ["orb_id"])).lists.orb_id);
  // Without an ID to find there is nothing to read.
  assert.deepEqual((await read([], ["colour"])).asked, ["triggers_types"]);

  // Without the tools the events still work, and the ID is typed. A rejected key is for the admin.
  const failing = (status) => composio("key", async (url) => (url.includes("/tools?") ? new Response("{}", { status }) : Response.json({ items: [event(["orb_id"], ["orb_id"])] }))).events({ slug: "zorb", name: "Zorb" });
  const { events: [{ settings: [orb] }], isWhole } = await failing(503);
  assert.deepEqual([orb.name, orb.listTool, isWhole], ["orb_id", undefined, false]);
  await assert.rejects(failing(401), { reason: "credential" });
});

// Closest: the test above, which only finds the tool. This one runs it.
test("the tool that lists a setting's values is asked with what was chosen, and its IDs stay as they are", async () => {
  const ids = ['{"id":9007199254740993,"name":"Big"}', '{"id":1,"name":"One"}'];
  const asked = [];
  let largest = Infinity;
  let refusal = () => Response.json({ successful: false, error: "limit is too large", data: {} });
  let data = `{"items":[${ids}]}`;
  const limit = { type: "integer" };
  const schema = { type: "object", properties: { board: { type: "integer" }, team: { type: "string" }, limit } };
  const client = composio("key", async (url, { body }) => {
    if (url.includes("/toolkits/")) return Response.json({ slug: "zorb", meta: { version: "1" } });
    if (!url.includes("/execute/")) return Response.json({ slug: "ZORB_LIST_ORBS", name: "List", description: "", version: "1", tags: ["readOnlyHint"], input_parameters: schema });
    const given = JSON.parse(body).arguments;
    asked.push(given);
    if (given.limit > largest) return refusal();
    return new Response(`{"successful":true,"data":${data}}`);
  });
  const list = { tool: "ZORB_LIST_ORBS", inputs: [{ name: "board", setting: "board_id" }, { name: "team", setting: "team_id" }, { name: "limit", value: 100 }] };
  const read = (settings) => client.listWith("zorb", list, { accountId: "ca_1", userId: "u1" }, "orb_id", settings);
  const rows = [{ id: "9007199254740993", name: "Big" }, { id: "1", name: "One" }];

  assert.deepEqual(await read({ board_id: "7", team_id: 8 }), rows);
  assert.deepEqual(asked, [{ board: 7, team: "8", limit: 100 }]);
  // A page can be too large where the tool doesn't say how large it can be.
  largest = 50;
  assert.deepEqual(await read({ board_id: "7", team_id: "8" }), rows);
  assert.deepEqual(asked.slice(1), [{ board: 7, team: "8", limit: 100 }, { board: 7, team: "8" }]);
  // A number that would become another one isn't asked for.
  for (const board_id of ["9007199254740993", "roadmap"]) await assert.rejects(read({ board_id, team_id: "8" }), { reason: "rejected" });
  assert.equal(await read({ board_id: "7" }), null);
  assert.equal(asked.length, 3);
  // Composio can refuse the size itself. Too many requests, or an answer that isn't clear, have nothing to do with it.
  const settings = { board_id: "7", team_id: "8" };
  refusal = () => Response.json({ error: { message: "limit must be at most 50" } }, { status: 400 });
  assert.deepEqual(await read(settings), rows);
  assert.equal(asked.length, 5);
  refusal = () => Response.json({}, { status: 429 });
  await assert.rejects(read(settings), { isBusy: true });
  largest = Infinity;
  data = '{"message":"none"}';
  await assert.rejects(read(settings), { reason: "rejected" });
  assert.equal(asked.length, 7);
  // Where the tool says how large it can be, the size isn't what was refused.
  [largest, limit.maximum] = [50, 100];
  refusal = () => Response.json({}, { status: 400 });
  await assert.rejects(read(settings), { reason: "rejected" });
  assert.equal(asked.length, 8);
});

// Closest: the test above, whose service is made up. These are the real ones, so a change of the rule shows what it does to each.
test("each setting of a real service gets the tool that lists it", () => {
  for (const { service, setting, needs, list, tools } of realLists) {
    const found = findList(service, { name: setting }, needs.map((name) => ({ name, required: true })), tools.map(([slug, required = [], description = ""]) => ({ slug, description, effect: "read", paid: false, deprecated: false, listsIds: true, input: { required } })));
    assert.equal(found?.tool ?? null, list, `${service}.${setting}`);
  }
});

test("the values of a setting are the list that its name says, or the only one, with the names that people know", () => {
  const names = (data, setting = "orb_id") => readRows(data, setting)?.map(({ id, name }) => [id, name]) ?? null;
  assert.deepEqual(names([{ id: "b1", name: "Roadmap", closed: false }, { id: "b2", name: "Old", closed: true }, { id: "b3", name: " " }]), [["b1", "Roadmap"], ["b3", "b3"]]);
  assert.deepEqual(names({ _links: [{ rel: "self" }], count: 1, lists: [{ gid: 7, title: "Seven" }, { gid: "8", displayName: "Eight", is_archived: true }] }), [["7", "Seven"]]);
  // YouTube keeps the title apart, and WhatsApp has a word of its own for it.
  assert.deepEqual(names({ items: [{ id: "p1", created_by: { name: "Sam" }, snippet: { title: "Talks" } }, { id: "n1", verified_name: "Acme" }, { id: "m1", topic: "Standup" }, { Id: "s1", Title: "Files" }] }), [["p1", "Talks"], ["n1", "Acme"], ["m1", "Standup"], ["s1", "Files"]]);
  // What something next to it is called isn't its name. Then its ID shows.
  assert.deepEqual(names({ groups: [{ id: "g1", group_name: "Top", board: { id: "b1", name: "Billing" } }, { id: "g2", assignee: { id: "u1", name: "Alex" } }, { id: "g3", board_name: "Billing", last_name: "Sam" }] }, "group_id"), [["g1", "Top"], ["g2", "g2"], ["g3", "g3"]]);

  // Each group is in a board, which has an ID too.
  const boards = { raw: { data: { boards: [{ id: "b1", name: "Roadmap", owners: [{ id: "u1", name: "Sam" }], groups: [{ id: "g1", title: "Top" }] }] } } };
  assert.deepEqual(names(boards, "group_id"), [["g1", "Top"]]);
  assert.deepEqual(names(boards, "board_id"), [["b1", "Roadmap"]]);
  // A service can have its own word for it. What is inside its rows, or next to them, isn't it.
  assert.deepEqual(names({ teams: [{ id: "t1", name: "Acme", members: [{ id: "u1", name: "Sam" }] }] }, "workspace_id"), [["t1", "Acme"]]);
  assert.deepEqual(names({ value: [{ id: "f1", displayName: "Inbox", childFolders: [{ id: "f2", displayName: "Old" }] }], errors: [] }, "folder_id"), [["f1", "Inbox"]]);
  assert.deepEqual(names({ groups: [], members: [{ id: "u1", name: "Sam" }] }, "group_id"), []);
  assert.deepEqual(names({ members: [{ id: "u1", name: "Sam" }], owners: [{ id: "u2", name: "Alex" }] }, "group_id"), null);
  // The list with the setting's name decides, also when its rows can't be read or are inside others. Then nothing else counts.
  assert.deepEqual(names({ items: [{ id: "b1", name: "Roadmap", groups: [{ id: "g1", title: "Top" }] }] }, "group_id"), null);
  assert.deepEqual(names({ groups: [{ group_id: "g1" }], members: [{ id: "u1", name: "Sam" }] }, "group_id"), null);
  // The same name comes before one that ends like it.
  assert.deepEqual(names({ groups: [{ group_id: "g1" }], userGroups: [{ id: "ug1", name: "Admins" }] }, "group_id"), null);
  assert.deepEqual(names({ userGroups: [{ id: "ug1", name: "Admins" }], groups: [{ id: "g1", name: "Top" }] }, "group_id"), [["g1", "Top"]]);
  // However deep it is.
  assert.deepEqual(names({ userGroups: [{ id: "u1", name: "Admins" }], data: { groups: [{ id: "g1", title: "Top" }] } }, "group_id"), [["g1", "Top"]]);
  // A group can be in a group.
  assert.deepEqual(names({ data: { groups: [{ id: "g1", title: "Top", groups: [{ id: "g2", title: "Inner" }] }] } }, "group_id"), [["g1", "Top"]]);
  // The setting's own kind of ID first, in whichever order the service has them.
  assert.deepEqual(names([{ uri: "zorb:1", gid: "g1", id: "1", name: "One" }]), [["1", "One"]]);
  assert.deepEqual(names([{ uri: "zorb:1", id: "1", gid: "g1", name: "One" }], "orb_gid"), [["g1", "One"]]);

  // No more than Convoy asks for, each once.
  assert.equal(names(Array.from({ length: 600 }, (_, index) => ({ id: index % 300, name: "Orb" }))).length, 250);
  assert.deepEqual(names([{ id: "x".repeat(501), name: "Long" }, { id: "1", name: "One" }]), [["1", "One"]]);
  assert.deepEqual(names({ items: [] }), []);
  // An answer without any list isn't an empty one.
  for (const data of [{ id: "me", name: "Sam" }, { rows: [{ rel: "x" }] }, { rows: [{ rel: "x", tags: [] }] }, null, "text"]) assert.equal(names(data), null);
  assert.equal(listsIds(undefined), true);
});

// Closest: the test above, for what an event is turned on with. This is what it brings along.
test("an event's fields come from its own data schema, and are read from the data by the same names", async () => {
  const text = (description = "") => ({ type: "string", description });
  const object = (properties) => ({ type: "object", properties });
  const named = object({ id: text(), name: text(), color: text("Hex color."), url: text() });
  const orb = {
    title: text(), description: text(), kind: { type: "string", enum: ["big", "small"] }, weight: { type: "number" }, loud: { type: "boolean" },
    tags: { type: "array", items: named }, words: { type: "array", items: text() }, ranges: { type: "array", items: object({ from: text() }) },
    state: named, owner: { type: ["object", "null"], properties: { email: text(), display_name: text() } }, priority: { type: "integer" }, priority_label: text(),
    id: text(), number: { type: "integer" }, orb_id: text(), ownerId: text(), idShort: text(), color: text(), web_url: text(), created_at: text(), date_closed: text(), due: text("ISO 8601 date."),
    start_dates: { type: "array", items: text() }, stamps: { type: "array", description: "ISO 8601 dates", items: { type: "string" } }, notes: { type: "array", description: "Each has an ISO 8601 date.", items: object({ title: text() }) },
    seen: { type: "string", format: "date-time" }, extra: { type: "object" }, "a.b": text(),
  };
  const type = (slug, properties) => ({ slug, name: slug, type: "poll", version: "1", config: {}, payload: object(properties) });
  const many = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`part${index}`, text()]));
  const items = [type("ZORB_ORB", orb), type("ZORB_MOVED", { event_type: text(), card: named, list_before: named, list_after: object({ name: text(), closed: { type: "boolean" } }), old: object({ closed: { type: "boolean" } }) }), type("ZORB_TWINS", { boss: text(), data: object({ boss_name: text(), team: object({ name: text(), display_name: text() }) }) }), type("ZORB_NONE", { event_type: text(), orb: { type: "object" } }), type("ZORB_MANY", many), { ...type("ZORB_BARE", {}), payload: undefined },
    type("ZORB_NAMES", { status: text(), from: object({ status: text(), name: { type: "array", items: text() } }), "from-status": text(), "名前": text(), trigger: text() }),
    type("ZORB_ODD", {
      title: text(),
      maker: object({ name: object({ first: text() }), display_name: text() }), crew: { type: "array", items: object({ name: object({ first: text() }) }) },
      team_id: { type: "string", enum: ["a", "b"] }, color: { type: "string", enum: ["red"] }, refs: { type: "array", items: { type: "string", format: "uuid" } },
      // A name and a list are left out like any other text.
      team: object({ name: { type: "string", format: "uuid" } }), files: { type: "array", items: object({ name: { type: "string", format: "uri" } }) }, colors: { type: "array", items: text() }, tokens: { type: "array", items: text() },
      hashes: { type: "array", items: text() }, ...Object.fromEntries(["uuids", "user_guids", "teamIDs", "imageURLs", "fix_versions"].map((key) => [key, { type: "array", items: text() }])), phase: object({ name: { type: "string", enum: ["New", "Old"] } }), topics: { type: "array", items: text() }, topics_name: { type: "string", format: "uuid" },
      note: { anyOf: [{ type: "string" }, { type: "null" }] }, labels: { type: "array", items: text() }, labels_name: { type: "object" },
    })];
  const { events: [found, moved, twins, none, all, bare, names, odd] } = await composio("key", async () => Response.json({ items })).events({ slug: "zorb", name: "Zorb" });
  const shown = ({ fields }) => fields.map(({ path, label, kind }) => [path, label, kind]);
  // What has a title is the item, so an object in it is only a name. Colours and data that only a program reads are left out.
  assert.deepEqual(shown(found), [
    ["title", "Title", "text"], ["description", "Description", "text"], ["kind", "Kind", "choice"], ["weight", "Weight", "number"], ["loud", "Loud", "boolean"], ["tags", "Tags", "list"], ["words", "Words", "list"],
    ["state", "State", "name"], ["owner", "Owner", "name"], ["priority_label", "Priority", "name"],
    ["id", "ID", "id"], ["number", "Number", "id"], ["orb_id", "Orb ID", "id"], ["ownerId", "Owner ID", "id"], ["idShort", "ID short", "id"], ["web_url", "Web URL", "link"],
    ["created_at", "Created at", "time"], ["date_closed", "Date closed", "time"], ["due", "Due", "time"], ["notes", "Notes", "list"], ["seen", "Seen", "time"],
  ]);
  assert.deepEqual(found.fields[2].options, ["big", "small"]);
  // Without a title it's a wrapper, whose objects count. A label that comes twice names its object.
  const isId = ([, , kind]) => kind === "id" || kind === "link";
  assert.deepEqual(shown(moved).filter((field) => !isId(field)), [["card.name", "Card", "name"], ["list_before.name", "List before", "name"], ["list_after.name", "List after", "name"], ["list_after.closed", "List after closed", "boolean"], ["old.closed", "Old closed", "boolean"]]);
  assert.deepEqual(shown(moved).filter(isId).slice(0, 2), [["card.id", "Card ID", "id"], ["card.url", "Card URL", "link"]]);
  // No two are called the same.
  assert.deepEqual(shown(twins), [["boss", "Boss", "name"], ["data.boss_name", "Boss name", "name"], ["data.team.name", "Team name", "name"], ["data.team.display_name", "Team display name", "name"]]);
  assert.deepEqual([none.fields, bare.fields, all.fields.length], [[], [], 100]);
  // Also not in the way that the CLI writes them. One without a name of its own keeps its path.
  assert.deepEqual(shown(names).map(([path, label]) => [path, label]), [["status", "Status"], ["from.status", "from.status"], ["from.name", "From"], ["from-status", "From status"], ["名前", "名前"], ["trigger", "trigger"]]);
  assert.equal(names.fields.find(({ path }) => path === "from.name").kind, "list");
  // What it is decides, however it is written down.
  assert.deepEqual(shown(odd), [["title", "Title", "text"], ["maker", "Maker", "name"], ["team_id", "Team ID", "id"], ["team", "Team", "id"], ["fix_versions", "Fix versions", "list"], ["phase", "Phase", "choice"], ["topics", "Topics", "list"], ["topics_name", "Topics name", "id"], ["note", "Note", "text"], ["labels", "Labels", "list"]]);
  assert.deepEqual(odd.fields.find(({ path }) => path === "phase").options, ["New", "Old"]);

  const data = { title: "Red orb", weight: 3, loud: false, tags: [{ id: "1", name: "Bug" }, null, { id: "2" }], words: ["a", "b"], state: { id: "s", name: "Open" }, owner: { email: "sam@acme.test", display_name: "Sam" }, priority: null, card: { name: "Ship it" }, empty: [], ranges: [{ from: "1" }], maker: { name: { first: "S" }, display_name: "Sam" }, crew: [{ name: null, title: "Lee" }, { name: " ", title: "Kim" }] };
  for (const [path, values] of [["title", ["Red orb"]], ["weight", ["3"]], ["loud", ["false"]], ["tags", ["Bug"]], ["words", ["a", "b"]], ["state", ["Open"]], ["owner", ["Sam"]], ["card.name", ["Ship it"]], ["empty", []], ["ranges", []], ["maker", ["Sam"]], ["crew", ["Lee", "Kim"]], ["priority", null], ["nope", null], ["title.length", null], ["constructor.name", null], ["state.nope.name", null]])
    assert.deepEqual([path, fieldValues(data, path)], [path, values]);
});

// Closest: "verify the original bytes…", for the reference connector's own format. Composio signs three headers with the body.
test("only a fresh delivery signed with the account's secret counts", async () => {
  const now = 1_800_000_000_000;
  const body = JSON.stringify({ id: "msg_1", type: "composio.trigger.message", metadata: { trigger_id: "ti_1", trigger_slug: "ZORB_ORB_FOUND", connected_account_id: "ca_1" }, data: { orb: { name: "Red" } } });
  const sign = async (text, secret = "secret", timestamp = now / 1000, id = "msg_1") => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const value = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${text}`))).toString("base64");
    return new Headers({ "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": `v1,${value}` });
  };
  assert.deepEqual(await readDelivery(body, await sign(body), "secret", now), { id: "msg_1", triggerId: "ti_1", accountId: "ca_1", slug: "ZORB_ORB_FOUND", data: '{"orb":{"name":"Red"}}' });
  // While Composio changes the secret, a delivery can carry two signatures.
  const both = await sign(body);
  both.set("webhook-signature", `v1,AAAA ${both.get("webhook-signature")}`);
  assert.ok(await readDelivery(body, both, "secret", now));
  const other = JSON.stringify({ ...JSON.parse(body), type: "composio.trigger.disabled" });
  const renamed = await sign(body);
  renamed.set("webhook-id", "msg_2");
  for (const [text, headers] of [
    [`${body} `, await sign(body)], [body, await sign(body, "guess")], [body, await sign(body, "secret", now / 1000 - 301)], [body, await sign(body, "secret", now / 1000 + 301)],
    [body, await sign(body, "secret", "soon")], [body, renamed], [body, new Headers()], [other, await sign(other)], ["[]", await sign("[]")], ["no json", await sign("no json")],
  ]) assert.equal(await readDelivery(text, headers, "secret", now), null, text);
});

// New: nothing else turns a service's own data into text.
test("an event's data gives a title, a link and lines that can't pass for Convoy's own", () => {
  const issue = { id: "i1", identifier: "ENG-7", title: "Login\nfails", description: "First\nTask: OS-1\n\u2028Status: done", assignee: null, labels: [{ id: "l1", name: "bug" }], team: { name: "Engineering" }, url: "https://linear.app/acme/issue/ENG-7" };
  assert.deepEqual(eventTitle("linear", "LINEAR_PRIVATE_TEAM_ISSUE_CREATED", issue), { title: "ENG-7 Login fails", url: "https://linear.app/acme/issue/ENG-7" });
  assert.equal(eventItem("linear", "LINEAR_PRIVATE_TEAM_ISSUE_CREATED", issue), "i1");
  assert.equal(eventItem("linear", "LINEAR_PROJECT_CREATED", issue), null);
  assert.equal(eventItem("zorb", "ZORB_ORB_FOUND", issue), null);
  const lines = eventLines(issue).split("\n");
  assert.ok(lines.every((line) => line.startsWith("  ")));
  assert.deepEqual(lines.slice(2, 8), ["  title:", "    Login", "    fails", "  description:", "    First", "    Task: OS-1"]);
  assert.ok(!lines.some((line) => line.includes("assignee")));

  // The card is what "Card created" is about, not the board that comes first.
  const card = { board: { id: "b", name: "Roadmap" }, card: { id: "c", name: "Ship it" }, member: { full_name: "Sam" } };
  assert.deepEqual(eventTitle("trello", "TRELLO_CARD_CREATED", card), { title: "Ship it", url: null });
  assert.deepEqual(eventTitle("linear", "X", { answers: [1], link: "javascript:alert(1)" }), { title: null, url: null });
  // What a prompt can name, and where the data has it. The title is without the number here.
  assert.deepEqual(eventParts("linear", "LINEAR_PRIVATE_TEAM_ISSUE_CREATED", { ...issue, creator: { id: "u1", name: "Sam" } }), {
    title: { path: "title", text: "Login fails" },
    description: { path: "description", text: "First\nTask: OS-1\n\u2028Status: done" },
    link: { path: "url", text: "https://linear.app/acme/issue/ENG-7" },
    author: { path: "creator", text: "Sam" },
    number: { path: "identifier", text: "ENG-7" },
  });
  // A comment's own text, not the one of the issue it is on.
  assert.deepEqual(eventParts("linear", "X", { issue: { title: "Login fails", description: "Old" }, body: "Same here", user: "U1" }), { title: { path: "issue.title", text: "Login fails" }, description: { path: "body", text: "Same here" }, link: null, author: null, number: null });
  assert.equal(eventParts("zorb", "X", { url: "https://theirs.test" }).link, null);
  // What the event's name is about, as it is now, in whichever order the data has it.
  const sides = (slug, one, other) => [{ ...one, ...other }, { ...other, ...one }].map((data) => eventParts("zorb", slug, data).title.text);
  assert.deepEqual(sides("TRELLO_BOARD_LABEL_UPDATED", { board: { name: "Engineering" } }, { label: { name: "Urgent" } }), ["Urgent", "Urgent"]);
  assert.deepEqual(sides("TRELLO_CARD_MOVED_TO_BOARD", { board: { name: "Engineering" } }, { card: { name: "Login" } }), ["Login", "Login"]);
  // With a second thing in the name, the data's own order says which one matters.
  assert.equal(eventParts("trello", "TRELLO_LABEL_ADDED_TO_CARD", { card: { name: "Fix login" }, label: { name: "Urgent" } }).title.text, "Fix login");
  // Trello's own word for the item, and not the name of what an item without one is in.
  assert.deepEqual(sides("TRELLO_CHECKLIST_ITEM_UPDATED", { checklist: { name: "Release QA" } }, { check_item: { name: "Clean build" } }), ["Clean build", "Clean build"]);
  for (const [slug, data] of [["TRELLO_BOARD_LABEL_UPDATED", { board: { name: "Engineering" }, label: { name: "", color: "red" } }], ["TRELLO_CARD_DELETED", { card: { id: "c" }, board: { name: "Engineering" } }]]) assert.equal(eventParts("trello", slug, data).title, null);
  assert.equal(eventParts("jira", "JIRA_ISSUE_UPDATED", { issue: { fields: { summary: "Login" } }, project: { name: "Web" } }).title.text, "Login");
  assert.equal(eventParts("linear", "LINEAR_PRIVATE_TEAM_ISSUE_CREATED", { id: "i1", title: "", team: { name: "Support" } }).title, null);
  assert.equal(eventParts("jira", "JIRA_ISSUE_CREATED", { id: "i1", fields: { summary: "Login" }, project: { name: "Web" } }).title.text, "Login");
  assert.equal(eventParts("linear", "LINEAR_PROJECT_UPDATE_POSTED", { id: "u1", project: { name: "Web" } }).title.text, "Web");
  // A comment never has a title, so what it's on gives one.
  assert.equal(eventParts("jira", "JIRA_COMMENT_CREATED", { comment: { body: "Hi" }, issue: { fields: { summary: "Login" } } }).title.text, "Login");
  // Nor is anything else around the item its name or its link, however deep it is and however the item has none.
  const around = { id: "x", name: "Support", url: "https://a.test/around" };
  for (const empty of [{}, { name: null, url: null }, { title: " ", url: "/relative" }]) for (const [slug, data] of [
    ["LINEAR_PRIVATE_TEAM_ISSUE_PROPERTIES_UPDATED", { id: "i1", ...empty, project: around }],
    ["LINEAR_PRIVATE_TEAM_COMMENT_CREATED", { id: "c1", body: "Hi", issue: { id: "i1", ...empty, team: around } }],
    ["BOX_NEW_FILE_ADDED_TRIGGER", { file: { id: "f1", ...empty, parent: around } }],
    ["TRELLO_COMMENT_ADDED_TO_CARD", { id: "c1", card: { id: "k1", ...empty }, board: around }],
    ["CRM_DEAL_UPDATED", { data: { id: "d1", ...empty, account: around } }],
    ["JIRA_ISSUE_UPDATED", { issue: { id: "i1", fields: { ...empty, parent: around } }, project: around }],
  ]) assert.deepEqual(eventTitle("linear", slug, data), { title: null, url: null }, `${slug} ${JSON.stringify(empty)}`);
  // With an ID of something at the top, or several things and none in the event's name, nothing says which one is the item.
  for (const [slug, data] of [
    ["MONDAY_ITEM_MOVED_TO_GROUP", { pulse_id: 7, dest_group: { id: "g", title: "Ready" } }],
    ["TRELLO_BOARD_MEMBER_ROLE_CHANGED", { id_member: "m", type: "makeAdminOfBoard", board: { id: "b", name: "Planning" }, member_creator: { id: "u", full_name: "Sam" } }],
    ["CRM_DEAL_WON", { account: { name: "Acme" }, pipeline: { name: "Sales" } }],
  ]) assert.equal(eventParts("trello", slug, data).title, null, slug);
  assert.equal(eventParts("trello", "TRELLO_CARD_VOTE_CHANGED", { voted: true, board: { name: "Planning" }, card: { name: "Login" } }).title.text, "Login");
  assert.equal(eventParts("trello", "TRELLO_WORKSPACE_UPDATED", { organization: { display_name: "Acme" }, old: { display_name: "Acme Inc" } }).title.text, "Acme");
  // Someone can nest their data as deep as it fits.
  for (const key of ["a", "data", "item"]) assert.equal(eventParts("zorb", "X", JSON.parse(`{"${key}":`.repeat(20_000) + "1" + "}".repeat(20_000))).title, null);
  // A comment without a link of its own has the one of its issue.
  assert.equal(eventParts("linear", "LINEAR_PRIVATE_TEAM_COMMENT_CREATED", { id: "c1", url: null, issue: { id: "i1", url: "https://a.test/i1" } }).link.text, "https://a.test/i1");
  assert.equal(eventParts("confluence", "CONFLUENCE_ATTACHMENT_ADDED_TRIGGER", { attachment: { id: "a1", title: "Plan", downloadLink: "/x", webuiLink: "https://a.test/plan" } }).link.text, "https://a.test/plan");
  // Other words for a title.
  for (const [slug, data] of [["ZOOM_NEW_MEETING_CREATED_TRIGGER", { meeting: { topic: "Plan" } }], ["MICROSOFT_TEAMS_CHANNEL_CREATED", { display_name: "Plan" }], ["GOOGLEDOCS_KEYWORD_DETECTED_TRIGGER", { document_title: "Plan" }]]) assert.equal(eventParts("zorb", slug, data).title?.text, "Plan", slug);
  // Also with the item's own word in front.
  for (const [slug, data] of [["ZOOM_MEETING_SUMMARY_UPDATED_TRIGGER", { summary: { summary_title: "Plan" } }], ["GOOGLESHEETS_NEW_SHEET_ADDED_TRIGGER", { spreadsheet_id: "s", sheet_name: "Plan" }], ["MONDAY_ITEM_DELETED", { item_id: 7, item_name: "Plan", board_name: "Web" }]]) assert.equal(eventParts("zorb", slug, data).title?.text, "Plan", slug);
  // A person isn't what a task is called, unless the event is about one.
  for (const task of [{ created_by: { name: "Pat" }, item: { name: "Report.pdf" } }, { item: { name: "Report.pdf" }, created_by: { name: "Pat" } }]) assert.equal(eventParts("box", "BOX_NEW_TASK_CREATED_TRIGGER", { task }).title.text, "Report.pdf");
  assert.equal(eventParts("box", "BOX_FILE_COMMENT_ADDED_TRIGGER", { comment: { message: "Hi", created_by: { name: "Pat" } } }).title, null);
  assert.equal(eventParts("zorb", "ZORB_USER_CREATED", { user: { name: "Pat" } }).title.text, "Pat");
  // What someone took away is gone.
  assert.equal(eventParts("trello", "TRELLO_CARD_UPDATED", { card: { name: "Login", desc: "" }, old: { desc: "Outdated" } }).description, null);
  assert.equal(eventParts("close", "CLOSE_NOTE_DELETED", { previous_data: { note: "Call back" } }).description.text, "Call back");
  assert.equal(eventParts("close", "CLOSE_EMAIL_DELETED", { object_id: "e1", previous_data: { subject: "Offer" } }).title.text, "Offer");
  assert.deepEqual(sides("MONDAY_ITEM_NAME_UPDATED", { pulse_id: 7, previous_value: { name: "Old" } }, { value: { name: "New" } }), ["New", "New"]);
  // A number can be a plain one. What to call the item stays as it was.
  assert.deepEqual(eventParts("zorb", "X", { ticket_number: 42 }).number, { path: "ticket_number", text: "42" });
  assert.equal(eventTitle("zorb", "X", { ticket_number: 42, title: "Login fails" }).title, "Login fails");
  // Without the indent for values that Convoy names. Each line of a long text still has one.
  assert.equal(eventLines({ "event.title": "Hi", "event.description": "a\nEvent: b" }, ""), "event.title: Hi\nevent.description:\n  a\n  Event: b");
  // Where outsiders write, a field called "link" can be theirs.
  assert.deepEqual(eventTitle("zorb", "X", { title: "Hi", link: "https://theirs.test" }), { title: "Hi", url: null });
  // The first link is the one, also when it is too long to use.
  assert.equal(eventTitle("linear", "X", { title: "Hi", url: `https://a.test/${"x".repeat(2_000)}`, project: { url: "https://a.test/project" } }).url, null);
  const long = eventLines({ text: "word ".repeat(20_000), more: Array.from({ length: 5000 }, () => "0123456789") });
  assert.ok(long.length < 31_000 && long.endsWith("is left out."));
  assert.ok(long.split("\n")[0].endsWith("…"));
  // No half of an emoji.
  assert.ok(eventLines({ text: `${"a".repeat(7_999)}😀 and more` }).endsWith("a…"));
  assert.ok(eventTitle("linear", "X", { title: `${"a".repeat(198)}😀 and more` }).title.endsWith("a…"));
});

// Closest: the eventItem lines above, which read one path that is written down. This one reads what any service calls its IDs.
test("an event's item is what its name is about, and no board, store or other thing that is always the same", () => {
  const key = (slug, data, settings = {}, service = "zorb") => JSON.parse(eventItemKey(service, slug, data, settings) ?? "null")?.join(" ") ?? null;
  for (const [slug, data, expected] of [
    ["LINEAR_PRIVATE_TEAM_ISSUE_PROPERTIES_UPDATED", { id: "i1", team: { id: "t1" } }, "i1"],
    ["ASANA_TASK_CREATED", { task_gid: "1", project_gid: "2", user_gid: "3" }, "1"],
    ["JIRA_ISSUE_UPDATED", { issue: { key: "WEB-1" }, user: { id: "u" } }, "WEB-1"],
    ["ASHBY_JOB_POSTING_UPDATED", { jobPosting: { id: "p", jobId: "j" } }, "p"],
    ["DISCORD_NEW_MESSAGE_TRIGGER", { message: { message_id: "m", channel_id: "c" } }, "m"],
    ["CRM_INVOICE_PAID", { data: { object: { id: "in_1" } } }, "in_1"],
    ["CRM_DEAL_WON", { deal_id: 7, account_id: 1 }, "7"],
    // What changed about the task is about the task. What was added to it isn't.
    ["CLICKUP_TASK_STATUS_UPDATED", { task_id: "t", team_id: "w" }, "t"],
    ["CLICKUP_TASK_COMMENT_POSTED", { task_id: "t", team_id: "w" }, null],
    ["TRELLO_MEMBER_ADDED_TO_BOARD", { board: { id: "b" } }, null],
    ["SHEETS_ROW_CHANGED", { spreadsheet_id: "s", board_id: "b" }, null],
    // The two together: the same label goes on many cards.
    ["TRELLO_LABEL_ADDED_TO_CARD", { board: { id: "b" }, card: { id: "c" }, label: { id: "l" } }, "l c"],
    // A reply comes with the ID of what it answers. Each one is an item of its own.
    ["MONDAY_SUBITEM_UPDATE_POSTED", { update_id: 41, reply_id: null, board_id: 11 }, "41"],
    ["MONDAY_SUBITEM_UPDATE_POSTED", { update_id: 41, reply_id: 42, board_id: 11 }, "41 42"],
    ["MONDAY_SUBITEM_UPDATE_POSTED", { update_id: 41, reply_id: 43, board_id: 11 }, "41 43"],
    ["SHOPIFY_SHOP_SETTINGS_UPDATED", { id: "store" }, null],
    ["ZORB_ORB_FOUND", { orb: { id: "  ", name: "Red" } }, null],
    ["ZORB_ORB_FOUND", { orb: { id: { deep: "x" } } }, null],
    ["ZORB_ORB_FOUND", { orb: { id: "x".repeat(501) } }, null],
  ]) assert.equal(key(slug, data, {}, slug.startsWith("SHOPIFY") ? "shopify" : "zorb"), expected, slug);
  // The one page that the automation watches: each change to it is news. The same label on another card too.
  assert.equal(key("WIKI_PAGE_UPDATED", { page_id: "p1" }, { page_id: "p1" }), null);
  assert.equal(key("WIKI_PAGE_UPDATED", { page_id: "p1" }, { space_id: "s1" }), "p1");
  assert.equal(key("TRELLO_LABEL_ADDED_TO_CARD", { card: { id: "c" }, label: { id: "l" } }, { label_id: "l" }), "c");
  // Some settings take a short link, a name or "me" for the ID. One that isn't an ID can have the same value as one.
  assert.equal(key("TRELLO_BOARD_UPDATED", { board: { id: "5f0c" } }, { board_id: "aB3x" }), null);
  assert.equal(key("GOOGLETASKS_TASK_LIST_CHANGED_TRIGGER", { task_list: { id: "L1" } }, { tasklist_id: "@default" }), null);
  assert.equal(key("LINEAR_PROJECT_PROPERTIES_UPDATED", { id: "p1" }, { project_id: "my-project" }), null);
  assert.equal(key("ZOOM_MEETING_DETAILS_CHANGED_TRIGGER", { meeting_details: { id: 7 } }, { meeting_id: "7" }), null);
  assert.equal(key("WIKI_PAGE_UPDATED", { id: "50" }, { limit: 50 }), "50");
  // The task that the assignment is for, and the file that has the version, can have the same number.
  assert.equal(key("BOX_NEW_TASK_ASSIGNMENT_TRIGGER", { task_assignment: { id: "42" } }, { task_id: "42" }), "42");
  assert.equal(key("BOX_FILE_VERSION_UPLOADED_TRIGGER", { file_version: { id: "42" }, file_id: "42" }, { file_id: "42" }), "42");
  assert.equal(key("JIRA_ISSUE_UPDATED", { issue: { id: "10000" } }, { project_id: 10000 }), "10000");
  assert.equal(key("JIRA_ISSUE_UPDATED", { id: "10000" }, { project_id: 10000 }), "10000");
  assert.equal(key("ZOOM_NEW_MEETING_PARTICIPANT_TRIGGER", { id: "sam" }, {}, "zoom"), null);
  assert.notEqual(eventItemKey("zorb", "LABEL_ADDED_TO_CARD", { label_id: "a b", card_id: "c" }, {}), eventItemKey("zorb", "LABEL_ADDED_TO_CARD", { label_id: "a", card_id: "b c" }, {}));
});

test("Convoy uses the account's webhook as it is, and refuses one in another format", async () => {
  const calls = [];
  const answer = (hooks) => composio("key", async (url, init) => {
    calls.push([init.method, url.split("/v3.1")[1], init.body && JSON.parse(init.body)]);
    return Response.json(init.method === "GET" ? { items: hooks } : { id: "ws_1", secret: "made", version: "V3" });
  });
  assert.equal(await answer([]).webhookSecret("https://convoy.test/a"), "made");
  assert.deepEqual(calls.splice(0)[1], ["POST", "/webhook_subscriptions", { webhook_url: "https://convoy.test/a", version: "V3", enabled_events: ["composio.trigger.message"] }]);
  const theirs = { id: "ws_2", secret: "theirs", version: "V3", webhook_url: "https://other.test", enabled_events: ["composio.trigger.message"] };
  assert.equal(await answer([theirs]).webhookSecret("https://convoy.test/a"), "theirs");
  // The fixture keeps it, as Composio does.
  const seen = [];
  for (let index = 0; index < 2; index++) await composio("demo_hook_1", (url, init) => (seen.push(init.method), composioFixture(url, init))).webhookSecret("https://convoy.test/a");
  assert.deepEqual(seen, ["GET", "POST", "GET"]);
  for (const changed of [{ version: "V2" }, { enabled_events: ["composio.trigger.disabled"] }]) await assert.rejects(answer([{ ...theirs, ...changed }]).webhookSecret("https://convoy.test/a"), { reason: "gone" });
  assert.ok(calls.every(([method]) => method === "GET"));
});

// Closest: the settings in "a service's events…", which has one link. These are the shapes of real ones.
test("a link gives an ID only where it has the known form of the service's links to that thing", () => {
  const file = "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms";
  const channel = "19%3A18447588c5144340862622317c9d8187%40thread.tacv2";
  // Each link is read for every ID setting of its service. What isn't named here has to be asked for.
  for (const [service, link, ids = {}] of [
    ["trello", "https://trello.com/b/TH6F0pTM/my-board", { board: "TH6F0pTM" }],
    ["trello", "https://trello.com/b/TsEwXyZa", { board: "TsEwXyZa" }],
    ["trello", "https://trello.com/c/XyZ12345/12-card-title"],
    ["trello", "https://trello.com/boards"],
    ["monday", "https://acme.monday.com/boards/5031079519/views/12345", { board: "5031079519" }],
    ["monday", "https://trello.com/b/TsEwXyZa/plan"],
    ["jira", "https://acme.atlassian.net/jira/software/c/projects/ENG/boards/711?assignee=1234", { board: "711" }],
    ["jira", "https://acme.atlassian.net/browse/ENG-1234"],
    ["asana", "https://app.asana.com/1/1200000000000001/project/1213430481840948/list/1213430481840950", { project: "1213430481840948" }],
    ["asana", "https://app.asana.com/0/1213430481840948/1213430481840999"],
    ["googlesheets", `https://docs.google.com/spreadsheets/d/${file}/edit?gid=0#gid=0`, { spreadsheet: file }],
    ["googlesuper", `https://docs.google.com/spreadsheets/u/1/d/${file}/edit`, { spreadsheet: file }],
    ["googleslides", `https://docs.google.com/presentation/d/${file}/edit`, { presentation: file }],
    ["googledocs", `https://docs.google.com/document/d/${file}`, { document: file }],
    ["googledocs", `https://docs.google.com/document/d/e/2PACX-${file}/pub`],
    ["googledrive", `https://drive.google.com/drive/u/0/folders/abc-${file}?usp=sharing`, { folder: `abc-${file}` }],
    ["googlesuper", `https://drive.google.com/file/d/${file}/view`, { file }],
    ["googledrive", `https://drive.google.com/open?id=${file}`],
    ["box", "https://app.box.com/file/209048910230", { file: "209048910230" }],
    ["box", "https://acme.app.box.com/folder/163551234567", { folder: "163551234567" }],
    ["clickup", "https://app.clickup.com/9012345678/v/li/901234567890", { list: "901234567890" }],
    ["clickup", "https://app.clickup.com/9012345678/v/l/8cabcde-1234"],
    ["confluence", "https://acme.atlassian.net/wiki/spaces/ENG/pages/123456789/Runbook+2026", { page: "123456789" }],
    ["youtube", "https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw", { channel: "UC_x5XG1OV2P6uZZ5FSM9Ttw" }],
    ["youtube", "https://www.youtube.com/@GoogleDevelopers"],
    ["youtube", "https://www.youtube.com/playlist?list=PLOU2XLYxmsIJ5Bl3HmuxKY5WE555cu9Uc", { playlist: "PLOU2XLYxmsIJ5Bl3HmuxKY5WE555cu9Uc" }],
    // Their forms aren't known well enough, or say another thing's ID too.
    ["airtable", "https://airtable.com/appZueQaLuTv7fSXjJx/tblCQdEDrzVc5QEQKf/viw123456789abcd"],
    ["discord", "https://discord.com/channels/123456789012345678"],
    ["microsoft_teams", `https://teams.microsoft.com/l/team/${channel}/conversations?groupId=e4642355-7ad2-4e70-bf86-c6a68891b6bb`],
    ["microsoft_teams", `https://teams.microsoft.com/l/channel/${channel}/General?groupId=e4642355-7ad2-4e70-bf86-c6a68891b6bb`],
    ["todoist", "https://app.todoist.com/app/project/roadmap-2027-6Jf8VQXxpwv56VQ7"],
    ["typeform", "https://form.typeform.com/to/x2DfMTz9"],
    ["zoom", "https://us02web.zoom.us/j/81234567890?pwd=abc"],
    // The right words on another host, or around them.
    ["trello", "https://trello.com.zorb.test/b/TsEwXyZa/plan"],
    ["trello", "https://zorb.test/trello.com/b/TsEwXyZa/plan"],
    ["trello", "https://trello.com/b/TsEwXyZa9/plan"],
    ["box", "https://app.box.com/s/abc/file/209048910230"],
  ])
    for (const { setting } of realLists.filter((item) => item.service === service && !item.setting.endsWith("uri"))) {
      const noun = setting.replace(/_?(id|gid)$/i, "").split("_").at(-1);
      assert.equal(idInLink(service, setting, link), ids[noun] ?? null, `${service}.${setting} in ${link}`);
    }
  assert.equal(idInLink("zorb", "board_id", "https://zorb.test/boards/1234"), null);
  assert.equal(idInLink("trello", "board_id", " https://trello.com/b/TsEwXyZa/100% "), "TsEwXyZa");
  for (const [name, text] of [["board_id", "TsEwXyZa"], ["board_id", "trello.com/b/TsEwXyZa"], ["board", "https://trello.com/b/TsEwXyZa"], ["board_uri", "https://trello.com/b/TsEwXyZa"]]) assert.equal(idInLink("trello", name, text), undefined, name);
});

// Closest: "a setting that takes an ID gets the service's own tool…", which finds the tool and not what depends on it.
test("a setting belongs to the one that it is picked in, also where nothing lists it", () => {
  const given = (name, required, rest) => ({ name, required, listed: false, ...rest });
  const picked = (setting) => ({ listTool: { tool: "X", inputs: setting ? [{ name: "in", setting }] : [] } });
  const of = (...settings) => Object.fromEntries(settings.map((setting) => [setting.name, belongsTo(setting, settings)]));
  assert.deepEqual(of(given("board_id", true, picked()), given("list_id", false, picked("board_id")), given("label", false)), { board_id: [], list_id: ["board_id"], label: [] });
  assert.deepEqual(of(given("spreadsheet_id", true, picked()), given("sheet_id", false), given("sheet_title", false)), { spreadsheet_id: [], sheet_id: ["spreadsheet_id"], sheet_title: [] });
  // One with a list of its own doesn't depend on another.
  assert.deepEqual(of(given("project_gid", true), given("tag_gid", false, picked())), { project_gid: [], tag_gid: [] });
  assert.deepEqual(of(given("base_id", true, { listed: true }), given("table_id", true)), { base_id: [], table_id: ["base_id"] });
  // Nothing says which one of these comes first, and none of them surely has a value.
  assert.deepEqual(of(given("base_id", true), given("table_id", true)), { base_id: [], table_id: [] });
  assert.deepEqual(of(given("drive_id", false, picked()), given("file_id", false)), { drive_id: [], file_id: [] });
});
