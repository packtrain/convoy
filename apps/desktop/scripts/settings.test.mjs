// The draft-flow test covers web defaults. Only Desktop has a pending native save.
// Drives the built Desktop app with a simulated native side. After building Desktop, run from root with Playwright on NODE_PATH.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

const { chromium } = createRequire(import.meta.url)("playwright");

async function settings(t, scene = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("https://desktop.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: "apps/desktop/dist" + (path === "/" ? "/index.html" : path) });
  });
  await page.route("https://registry.npmjs.org/@useconvoy/cli/latest", route =>
    route.fulfill({ json: { version: "0.100.0" }, headers: { "Access-Control-Allow-Origin": "*" } }));
  await page.addInitScript(scene => {
    const computer = { name: "Studio Mac", destination: "https://desktop.test", environmentId: "mac" };
    window.__TAURI_INTERNALS__ = {
      async invoke(cmd, args = {}) {
        const { input } = args;
        switch (input?.op ?? cmd) {
          case "enrollments": return window.removed ? [] : (scene.saved ?? ["https://saved.test"]).map(url => ({ url, environmentId: "mac", name: "Studio Mac" }));
          case "adopt": if (scene.hold) return new Promise(() => {});
            return { removed: true };
          case "load_config": return { computer: scene.legacy || window.signedOut ? null : computer, approval: scene.approval, offer: !!scene.offer && !window.declined, profiles: scene.approval ? [] : [{ key: "local", name: "Local", paths: ["/old"] }], primaryProfile: "local" };
          case "decline": window.declined = input.environmentIds; return {};
          case "signOut": window.signedOut = window.removed = true; return {};
          case "pause": window.paused = input.paused; return {};
          case "registered": return { folder: "/code/api" };
          case "folder": window.events.push("folder"); return { folder: "/new" };
          case "connect": window.connected = input.project; return { profileKey: "api", folder: "/code/api" };
          case "plugin:dialog|open": return "/new";
          // The backend's answers by function name, through Tauri's fetch: one chunk that ends in 0, then an end marker.
          case "plugin:http|fetch": window.body = scene.answers[JSON.parse(new TextDecoder().decode(new Uint8Array(args.clientConfig.data))).path]; return 1;
          case "plugin:http|fetch_send": return { status: 200, statusText: "", url: "https://saved.test", headers: [], rid: 1 };
          case "plugin:http|fetch_read_body": {
            if (window.body === undefined) return [1];
            const bytes = new TextEncoder().encode(JSON.stringify({ status: "success", value: window.body }));
            window.body = undefined;
            return [...bytes, 0];
          }
          case "plugin:dialog|message":
            window.asked = args.message;
            window.events.push("ask");
            return window.accept ? args.buttons.OkCancelCustom[0] : "Cancel";
          case "set_work_folder":
            if (window.active && !args.confirmed) return false;
            window.events.push("saved");
            return true;
          case "desktop_status": return { headline: "Connected", paused: window.paused ?? !!scene.paused, runs: 0 };
          case "settings": {
            const account = { ...computer, runs: [], accessible: [], preferredAgent: "codex" };
            if (!window.holdRead) return account;
            return new Promise(resolve => {
              window.finishRead = () => resolve({ ...account, name: "Refreshed" });
            });
          }
          case "serviceVersion": return window.service ?? { version: "0.99.0", canUpdate: true };
          case "updateService":
            window.events.push(input.release);
            window.service = { version: "0.99.0", pendingVersion: input.release };
            return;
          case "projects":
            if (window.failList) throw "Couldn't list the projects.";
            return { projects: (scene.projects ?? []).map(item => window.paused === false ? { ...item, status: "sleeping" } : item), concurrency: 10, applied: !!window.applied };
          case "detect_agents": return ["claude-code", "codex", "cursor"].map((kind, i) =>
            ({ kind, installed: true, version: ["2.1.358", "0.178.0", "2026.07.01-41b2de7"][i] }));
          case "agents": return { "claude-code": { login: "signed-in" }, codex: { login: "signed-in" } };
          case "update": return new Promise((resolve, reject) => {
            window.save = () => resolve(input.preferredAgent);
            window.failSave = () => reject("Save failed");
          });
        }
      },
    };
  }, scene);
  await page.setViewportSize({ width: 950, height: 900 });
  await page.goto("https://desktop.test/");
  return page;
}

test("projects added with the CLI are labeled and named before sign-out", async t => {
  const page = await settings(t, { projects: [
    { profileKey: "api", name: "Billing API", folder: "/code/api", projectId: "p1", source: "cli", status: "online", activeRuns: 0 },
    { profileKey: "desktop-2", name: "Both ways", folder: "/code/both", projectId: "p2", hasCliProfile: true, status: "online", activeRuns: 0 },
  ] });
  await page.evaluate(() => { window.events = []; });
  await page.getByText("Set up in Terminal", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Sign out…" }).click();
  await page.waitForFunction(() => !!window.asked);
  assert.match(await page.evaluate(() => window.asked), /Billing API, Both ways/);
  // Without a list it can't say what else disconnects, so it doesn't ask (CR OS-3412 round 1 #5).
  await page.evaluate(() => { window.asked = undefined; window.failList = true; });
  await page.getByRole("button", { name: "Sign out…" }).click();
  await page.getByText("Couldn't list the projects.").first().waitFor();
  assert.equal(await page.evaluate(() => window.asked), undefined);
  // The legacy profile stays, and this Mac can be connected in the browser again (#6).
  await page.evaluate(() => { window.failList = false; window.accept = true; });
  await page.getByRole("button", { name: "Sign out…" }).click();
  await page.getByRole("button", { name: "Connect…", exact: true }).click();
  await page.getByLabel("Convex deployment URL").waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Set up in Terminal", { exact: true }).first().waitFor();
});

// The label test above never pauses (CR OS-3412 round 1 #8).
test("resuming reads the projects again, so an idle one no longer shows as not running", async t => {
  const page = await settings(t, { paused: true, projects: [
    { profileKey: "api", name: "Billing API", folder: "/code/api", projectId: "p1", source: "cli", status: "stopped", activeRuns: 0 },
  ] });
  await page.getByRole("button", { name: "Resume" }).click();
  await page.getByText("Ready", { exact: true }).waitFor();
});

// No other test starts without an enrollment, which is where the saved connection is offered.
test("a saved connection that was removed on the web leads to setup for that server", async t => {
  const page = await settings(t, { legacy: true });
  // Another server is one click away too, and Back returns here (round 2 #5).
  await page.getByRole("button", { name: "Use a different Convoy server" }).click();
  await page.getByLabel("Convex deployment URL").waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Set up in Terminal", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Add to this app" }).click();
  await page.getByText("This connection was removed in Convoy", { exact: false }).waitFor();
  assert.equal(await page.getByLabel("Convex deployment URL").inputValue(), "https://saved.test");
});

// The removed connection above is the only one (CR OS-3412 round 1 #4).
test("only one saved connection can be taken over at a time", async t => {
  const page = await settings(t, { legacy: true, hold: true, saved: ["https://saved.test", "https://other.test"] });
  const use = page.getByRole("button", { name: "Add to this app" });
  await use.first().click();
  await page.getByText("Connecting…", { exact: true }).last().waitFor();
  assert.equal(await use.count(), 1);
  // Also after a look at another tab (round 2 #4).
  await page.getByRole("button", { name: "Workspaces" }).click();
  await page.getByRole("button", { name: "Overview" }).click();
  assert.equal(await use.count(), 1);
  assert.ok(await use.isDisabled());
});

// No other test goes through setup's project step (CR OS-3412 round 1 #7).
test("setup keeps the folder of a project the CLI already added, without checking another", async t => {
  const enrollment = { url: "https://saved.test", apiKey: "test", environmentId: "new", name: "Mac" };
  const page = await settings(t, { legacy: true, approval: { enrollment, origin: "https://desktop.test" }, answers: {
    "appVersion/core:get": {}, "organizations/core:listForUser": [{ name: "Acme", slug: "acme" }],
    "projects/core:listAccessible": [{ _id: "p1", name: "Billing API", alias: "BIL", organizationName: "Acme", organizationSlug: "acme", isArchived: false }],
  } });
  await page.evaluate(() => { window.events = []; });
  await page.getByRole("button", { name: /set up Claude Code/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Open Convoy" }).waitFor();
  await page.getByText("/code/api").first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.events), []);
  assert.equal(await page.evaluate(() => window.connected.id), "p1");
});

// The takeover tests above start in Settings, which this Mac opens only once the question is answered.
test("a Mac with projects set up in Terminal is asked once whether to add its connection", async t => {
  const page = await settings(t, { legacy: true, offer: true });
  await page.getByRole("heading", { name: "Convoy already runs on this Mac" }).waitFor();
  assert.equal(await page.getByText("saved.test").count(), 0);
  await page.getByRole("button", { name: "Use a different Convoy server" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await page.getByText("Manage this Mac from the app").waitFor();
  assert.deepEqual(await page.evaluate(() => window.declined), ["mac"]);
});

test("preferred agent updates during save and rolls back on failure", async t => {
  const page = await settings(t);
  await page.getByRole("button", { name: "Agents" }).click();
  const picker = page.getByRole("combobox", { name: "Preferred agent" });
  await picker.click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  await page.waitForFunction(() => !!window.failSave);
  if (!(await picker.innerText()).includes("Claude Code")) throw Error("Still showing " + await picker.innerText());
  if (await page.getByRole("button", { name: "Pause" }).isDisabled()) throw Error("Settings blocked");
  await page.evaluate(() => window.failSave());
  await page.getByText("Save failed", { exact: false }).first().waitFor({ timeout: 2000 });
  if (!(await picker.innerText()).includes("Codex")) throw Error("Missing rollback");

  await picker.click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  await page.evaluate(() => {
    window.holdRead = true;
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForFunction(() => !!window.finishRead);
  await page.evaluate(() => window.save());
  await page.waitForFunction(() => !document.querySelector('[role="combobox"]').disabled);
  await page.evaluate(() => window.finishRead());
  await page.getByRole("heading", { name: "Refreshed" }).waitFor();
  if (!(await picker.innerText()).includes("Claude Code")) throw Error("Stale refresh replaced saved agent");
});

// The agent picker test doesn't exercise native folder changes or confirmation.
test("work folder changes wait for consent only when the profile is busy", async t => {
  const page = await settings(t);
  await page.getByRole("button", { name: "Workspaces" }).click();
  const change = page.getByRole("button", { name: "Change…" }).last();
  await page.evaluate(() => { window.active = true; window.events = []; });
  await change.click();
  assert.deepEqual(await page.evaluate(() => window.events), ["ask"]);
  await page.evaluate(() => { window.accept = true; });
  await change.click();
  assert.deepEqual(await page.evaluate(() => window.events), ["ask", "ask", "saved"]);
  await page.evaluate(() => { window.active = false; });
  await change.click();
  assert.deepEqual(await page.evaluate(() => window.events), ["ask", "ask", "saved", "saved"]);
});

// The folder test doesn't open Preferences or receive a limit refresh.
test("thread limit warning explains the saved value on demand and clears on confirmation", async t => {
  const page = await settings(t);
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByLabel("Threads at once").waitFor();
  const warning = page.getByRole("button", { name: "Thread limit may differ" });
  assert.ok(await warning.isVisible());
  await warning.click();
  await page.getByText(/10-thread limit/).first().waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => { window.applied = true; window.dispatchEvent(new Event("focus")); });
  await warning.waitFor({ state: "hidden" });
  await page.getByText("Background service", { exact: true }).waitFor();
  await page.getByText(/Version 0.99.0/).waitFor();
});

// The limit test doesn't change service versions or exercise the update dialog.
test("service update pins the confirmed release and waits for the running version", async t => {
  const page = await settings(t);
  await page.evaluate(() => { window.events = []; });
  await page.getByRole("button", { name: "Preferences" }).click();
  const update = page.getByRole("button", { name: "Update service" });
  await update.click();
  assert.deepEqual(await page.evaluate(() => window.events), ["ask"]);
  await page.evaluate(() => { window.accept = true; });
  await update.click();
  await page.getByText(/Restart pending/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.events), ["ask", "ask", "0.100.0"]);
  assert.equal(await update.count(), 0);
  await page.evaluate(() => {
    window.service = { version: "0.100.0", canUpdate: true };
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByText(/Version 0.100.0/).waitFor();
  assert.equal(await update.count(), 0);
});

// The update test has a reachable registry and never retries a failed lookup.
test("offline checks retain the running version and retry without offering a downgrade", async t => {
  const page = await settings(t);
  await page.route("https://registry.npmjs.org/**", route => route.abort());
  await page.evaluate(() => { window.service = { version: "1.0.0", canUpdate: true }; });
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByText(/Version 1.0.0 · Couldn’t check/).waitFor();
  await page.unroute("https://registry.npmjs.org/**");
  const result = page.waitForResponse("https://registry.npmjs.org/@useconvoy/cli/latest");
  await page.getByRole("button", { name: "Check again" }).click();
  await result;
  await page.getByText("Version 1.0.0", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Update service" }).count(), 0);
});
