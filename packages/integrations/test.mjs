import { test } from "node:test";
import assert from "node:assert/strict";
import {
  composio,
  composioFixture,
  execute,
  linearIssueOperation,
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
    [() => Response.json({ successful: true, data: { errors: [{ message: "Forbidden", extensions: { cause: "Entity not found: Issue" } }] } }), "rejected"],
    [() => Response.json({ successful: true, data: { errors: [{ message: "Entity not found: User", path: ["issue", "assignee"] }] } }), "rejected"],
  ];
  for (const [answer, reason] of answers) {
    let calls = 0;
    const read = composio("secret-key", async () => (calls++, answer())).linearIssue(binding, "team_eng", "ENG-1");
    if (reason) await assert.rejects(read, (error) => error.reason === reason && !error.message.includes("secret-key"));
    else assert.equal(await read, null);
    assert.equal(calls, 1);
  }
});

// New: the closest test covers the reference account, which has no gateway account around it.
test("a composio account signs in to Linear read-only and reads only the granted team", async () => {
  const sent = [];
  const gateway = composio("demo_acme_1", (url, init) => (sent.push([url, init]), composioFixture(url, init)));
  assert.deepEqual(await gateway.identify(), { id: "pr_acme", name: "acme" });
  const link = await gateway.connectLinear("convoy:1", "https://app.test/back");
  const config = sent.map(([, init]) => init.body && JSON.parse(init.body)).find((body) => body?.auth_config);
  assert.equal(config.auth_config.credentials.scopes, "read");
  assert.equal(await gateway.linearSignIn(link.accountId), "ready");
  const binding = { accountId: link.accountId, userId: "convoy:1" };
  const { identity, teams } = await gateway.linearWorkspace(binding);
  assert.deepEqual([identity.name, teams[0].id], ["acme workspace", "team_eng"]);
  assert.equal((await gateway.linearIssue(binding, "team_eng", "ENG-1")).id, "ENG-1");
  assert.equal(await gateway.linearIssue(binding, "team_eng", "DES-1"), null);
  await assert.rejects(composio("demo_other_1", composioFixture).linearSignIn(link.accountId), /404/);
  for (const [change, expected] of [
    [{ requested_scopes: ["read", "write"] }, "broad"],
    [{ requested_scopes: [] }, "broad"],
    [{}, "broad"],
    [{ status: "INITIATED" }, "unfinished"],
  ]) {
    const account = { status: "ACTIVE", toolkit: { slug: "linear" }, ...change };
    assert.equal(await composio("k", async () => Response.json(account)).linearSignIn("ca_1"), expected);
  }
  const reviewed = { id: "ac_old", name: "Convoy read-only", status: "ENABLED", toolkit: { slug: "linear" }, is_composio_managed: true };
  for (const [change, expected] of [
    [{ credentials: { scopes: "read" } }, "ac_old"],
    [{ credentials: { scopes: "read,write" } }, "ac_acme"],
    [{ credentials: { scopes: "read" }, is_composio_managed: false }, "ac_acme"],
    [{}, "ac_acme"],
  ]) {
    let used;
    await composio("demo_acme_1", (url, init) => {
      if (init.method === "GET") return Response.json({ items: [{ ...reviewed, ...change }] });
      used = JSON.parse(init.body).auth_config_id;
      return composioFixture(url, init);
    }).connectLinear("convoy:1", "https://app.test/back");
    assert.equal(used, expected);
  }
  for (const input of [undefined, {}, { issue: "mutation { x }" }, { issue: "ENG-1\n" }])
    assert.throws(() => linearIssueOperation.parse(input), /ENG-123/);
});
