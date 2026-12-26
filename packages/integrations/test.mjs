import { test } from "node:test";
import assert from "node:assert/strict";
import {
  composio,
  composioFixture,
  execute,
  gatewayOperation,
  gatewayService,
  gatewayServices,
  referenceAccount,
  referenceFixture,
  registry,
} from "./index.ts";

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

const read = (gateway, id, binding, grant, input) => {
  const service = gatewayService(id.split(".")[0]);
  return gateway.read(service, gatewayOperation(service, id), binding, grant, input);
};
const team = { identityId: "org_acme", resourceId: "team_eng" };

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
    assert.deepEqual(await gateway.identify(), { id: "pr_acme", name: "acme" });
    const { accountId } = await gateway.connect(service, "convoy:1", "https://app.test/back");
    const config = sent.map(([, init]) => init.body && JSON.parse(init.body)).find((body) => body?.auth_config);
    assert.deepEqual([config.toolkit.slug, config.auth_config.credentials.scopes], [id, scopes]);
    assert.equal(await gateway.signIn(service, accountId), "ready");
    const binding = { accountId, userId: "convoy:1" };
    const { identity, resources: found } = await gateway.workspace(service, binding);
    assert.deepEqual([identity.name, found.map((item) => item.name)], [account, resources]);
    const grant = { identityId: identity.id, resourceId: found[0].id };
    assert.equal((await read(gateway, `${id}.get_issue`, binding, grant, { issue: granted })).issue.id, granted);
    for (const issue of foreign) assert.equal(await read(gateway, `${id}.get_issue`, binding, grant, { issue }), null);
    const { issues } = await read(gateway, `${id}.list_issues`, binding, grant, {});
    assert.deepEqual(issues.map((issue) => issue.id), [granted, granted.replace("1", "2")]);
    await assert.rejects(composio("demo_other_1", composioFixture).signIn(service, accountId), /404/);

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
      assert.equal(await answer({ status: "ACTIVE", toolkit: { slug: id }, ...change }).signIn(service, "ca_1"), expected);
    const reviewed = { id: "ac_old", name: "Convoy read-only", status: "ENABLED", toolkit: { slug: id }, is_composio_managed: true };
    for (const [change, expected] of [
      [{ credentials: { scopes } }, "ac_old"],
      [{ credentials: { scopes: `${scopes},write` } }, `ac_acme_${id}`],
      [{ credentials: { scopes }, is_composio_managed: false }, `ac_acme_${id}`],
      [{}, `ac_acme_${id}`],
    ]) {
      let used;
      await composio("demo_acme_1", (url, init) => {
        if (init.method === "GET") return Response.json({ items: [{ ...reviewed, ...change }] });
        used = JSON.parse(init.body).auth_config_id ?? used;
        return composioFixture(url, init);
      }).connect(service, "convoy:1", "https://app.test/back");
      assert.equal(used, expected);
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
