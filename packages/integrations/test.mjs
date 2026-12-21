import { test } from "node:test";
import assert from "node:assert/strict";
import { registry, referenceAccount, referenceFixture, execute } from "./index.ts";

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
