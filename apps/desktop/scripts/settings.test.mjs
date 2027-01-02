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
          case "load_config": return { computer: scene.legacy || window.signedOut ? null : computer, approval: scene.approval, offer: !!scene.offer && !window.declined, profiles: scene.approval ? [] : (scene.profiles ?? [{ key: "local", name: "Local", url: "https://old.test", projectId: "old", paths: ["/old"] }]).filter(({ key }) => key !== window.forgotten), primaryProfile: "local" };
          case "forget_connection": if (window.failForget) throw "No space left"; window.forgotten = args.profileKey; return;
          case "change": case "locate": window.events.push(input.confirmed ? `${input.op} ${input.profileKey} ${input.previous ?? ""} ${input.folder}` : "look");
            return { folder: input.folder, same: false, identity: "7:7", saved: !!input.confirmed };
          case "disconnect": case "reconnect": case "recreate": window.events.push(`${input.op} ${input.profileKey}`);
            return {};
          case "reconnectSaved": window.events.push(`reconnectSaved ${input.profileKey} ${input.projectId} ${input.folder} ${input.identity} ${input.previous}`);
            if (window.failSaved) throw "The folders changed meanwhile.";
            // The native side drops what the CLI stopped for good, also without a window.
            window.forgotten = input.profileKey;
            return { profileKey: "api", kept: false };
          case "plugin:opener|open_url": window.events.push(args.url); return;
          case "desktop_open": window.events.push(`${args.action} ${args.profile ?? ""}`); return;
          case "location": window.events.push(`location ${input.folder}`); return {};
          case "decline": window.declined = input.environmentIds; return {};
          case "signOut": window.signedOut = window.removed = true; return {};
          case "pause": window.paused = input.paused; return {};
          case "registered": return { folder: "/code/api" };
          case "add": if (input.project.folder === "/suggested") throw "Use Change to choose a folder for this project."; window.added = input.project; return {};
          case "folder": window.events.push("folder"); return { folder: input.picked ?? scene.suggested ?? "/new", identity: "7:7" };
          case "connect": window.connected = input.project; return { profileKey: "api", folder: "/code/api" };
          case "plugin:dialog|open": return window.pick ?? "/new";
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
          case "desktop_status": return { headline: "Connected", paused: window.paused ?? !!scene.paused, runs: scene.runs ?? 0, connections: scene.connections };
          case "settings": {
            window.reads = (window.reads ?? 0) + 1;
            const account = { ...computer, runs: [], accessible: scene.accessible ?? [], location: "/Users/me/Documents/Convoy", preferredAgent: "codex" };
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
  if (scene.clock) await page.clock.install();
  await page.goto("https://desktop.test/");
  return page;
}

test("projects added with the CLI are named before sign-out", async t => {
  const page = await settings(t, { projects: [
    { profileKey: "api", name: "Billing API", folder: "/code/api", projectId: "p1", source: "cli", status: "online", activeRuns: 0 },
    { profileKey: "desktop-2", name: "Both ways", folder: "/code/both", projectId: "p2", hasCliProfile: true, status: "online", activeRuns: 0 },
  ] });
  await page.evaluate(() => { window.events = []; });
  await page.getByText("Billing API").waitFor();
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
  await page.getByRole("heading", { name: "Saved on this Mac" }).waitFor();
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
  await page.getByRole("heading", { name: "Saved on this Mac" }).waitFor();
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

const url = "https://a.convex.cloud", MENU = ["Open in Convoy", "Show in Finder", "Change folder…", "Folder permissions…", "Disconnect…"];
const workspaces = [
  { profileKey: "desktop-1", name: "Convoy", folder: "/code/convoy", projectId: "p1", status: "online", activeRuns: 1, older: ["matched"] },
  { profileKey: "api", name: "Billing API", folder: "/code/api", projectId: "p2", source: "cli", status: "sleeping", activeRuns: 0 },
  { profileKey: "docs", name: "Docs", folder: "/code/docs", projectId: "p3", source: "cli", status: "disconnected", activeRuns: 0 },
  { profileKey: "ops", name: "Ops", folder: "/code/ops", projectId: "p4", source: "cli", status: "disconnected", activeRuns: 0, problem: "missing" },
];
const accessible = [...workspaces, { projectId: "p5", name: "OpenSana" }].map(({ projectId, name }) => ({ _id: projectId, name, alias: name.slice(0, 3).toUpperCase(), organizationName: "Acme", organizationSlug: "acme", profileKey: "-" }));
/** Focus returns a moment after a menu or a question closes. */
const focused = (page, label) => page.waitForFunction(label => document.activeElement?.getAttribute("aria-label") === label, label);
const manage = async (t, scene) => {
  const page = await settings(t, { projects: workspaces, accessible, ...scene });
  await page.evaluate(() => { window.events = []; });
  await page.getByRole("button", { name: "Workspaces" }).click();
  const menu = name => page.getByRole("button", { name: "Actions for " + name, exact: true });
  await menu("Convoy").waitFor();
  return { page, menu, items: () => page.getByRole("menuitem").allInnerTexts(), choose: name => page.getByRole("menuitem", { name, exact: true }).click(), events: () => page.evaluate(() => window.events.splice(0)) };
};

// The sign-out test lists projects too, but opens no menu (OS-3415).
test("every connected workspace has the same menu by keyboard, whoever registered it", async t => {
  const { page, menu, items, choose, events } = await manage(t, { connections: { matched: 2 }, profiles: [{ key: "matched", name: "Older", url, projectId: "p1", paths: ["/code/convoy"] }] });
  // One row for a workspace that an older profile runs too, with the threads of both.
  for (const status of ["Working · 3 threads", "Ready", "Disconnected", "Folder missing"]) await page.getByText(status, { exact: true }).waitFor();
  assert.deepEqual([await page.getByText("Older", { exact: true }).count(), await page.getByText("Saved on this Mac").count(), await page.getByText("Set up in Terminal", { exact: true }).count()], [0, 0, 0]);
  for (const name of ["Convoy", "Billing API"]) {
    await menu(name).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor();
    assert.deepEqual(await items(), MENU);
    for (const item of MENU.slice(0, 2)) {
      await page.waitForFunction(item => document.activeElement.textContent === item, item);
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    await focused(page, "Actions for " + name);
  }
  await menu("Billing API").click(); await choose("Show in Finder");
  await menu("Billing API").click(); await choose("Open in Convoy");
  await page.waitForFunction(() => window.events.length === 2);
  assert.match(String(await events()), /^folder api,https:\/\/desktop\.test\/.*BIL/);
  await menu("Docs").click();
  assert.deepEqual(await items(), [...MENU.slice(0, 4), "Reconnect"]);
  await choose("Reconnect");
  // A broken folder is repaired first, and that alone doesn't reconnect it.
  await menu("Ops").click();
  assert.deepEqual(await items(), ["Open in Convoy", "Recreate…", "Folder permissions…"]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Locate Ops" }).click();
  await page.getByText("Queued work waits until you reconnect it", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Use folder" }).press("Enter");
  await page.waitForFunction(() => window.events.some(event => event.startsWith("locate")));
  assert.deepEqual(await events(), ["reconnect docs", "look", "locate ops  /new"]);
});

// The menu test confirms nothing but a repair (OS-3415).
test("a folder change names both folders, and it and a disconnect wait for the answer", async t => {
  const { page, menu, choose, events } = await manage(t);
  const list = page.getByLabel("Workspaces on this Mac", { exact: true });
  const height = async () => (await list.boundingBox()).height;
  const before = await height();
  const question = page.getByRole("alertdialog");
  const text = async () => (await question.innerText()).replaceAll("\u200b", "");
  await menu("Billing API").click(); await choose("Change folder…");
  await question.waitFor();
  // The question never grows the row it is about.
  assert.equal(await height(), before);
  assert.match(await text(), /^Change folder for Billing API\n+Current folder\n+\/code\/api\n+New folder\n+\/new\n/);
  // Another folder can be chosen without starting over, and the details wait behind the (i).
  await page.evaluate(() => { window.pick = "/other"; });
  await question.getByRole("button", { name: "Choose…" }).click();
  await question.getByText("/other").waitFor();
  await question.getByRole("button", { name: "About running work" }).click();
  await page.getByText(/A running turn finishes in the current folder first/).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await question.isVisible());
  await page.keyboard.press("Escape");
  await question.waitFor({ state: "hidden" });
  await focused(page, "Actions for Billing API");
  assert.deepEqual(await events(), ["look", "look"]);
  await menu("Billing API").click(); await choose("Change folder…");
  await page.getByRole("button", { name: "Change folder", exact: true }).click();
  await question.waitFor({ state: "hidden" });
  await menu("Billing API").click(); await choose("Disconnect…");
  assert.match(await text(), /^Disconnect Billing API\?\n+Folder\n+\/code\/api\n/);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.waitForFunction(() => window.events.some(event => event.startsWith("disconnect")));
  assert.deepEqual(await events(), ["look", "change api /code/api /other", "disconnect api"]);
});

// The menu test hides the older profile, since its workspace is listed (OS-3415).
test("an older profile that no workspace matches can be inspected, moved, reconnected or removed from Desktop", async t => {
  const local = { key: "local", name: "OpenSana Local", url, projectId: "p5", paths: ["/code/opensana"] };
  const { page, menu, items, choose, events } = await manage(t, { connections: { local: 0 }, profiles: [local] });
  const about = page.getByText("An earlier setup saved these folders", { exact: false });
  assert.equal(await about.count(), 0);
  await page.getByRole("button", { name: "About saved folders" }).click();
  await about.waitFor();
  await page.keyboard.press("Escape");
  await menu("OpenSana Local").click();
  assert.deepEqual(await items(), ["Show in Finder", "Change folder…", "Reconnect…", "Remove from Desktop…"]);
  await choose("Reconnect…");
  // Its own project is suggested. One that is connected with another folder says so first.
  await page.getByRole("alertdialog").getByText("/code/opensana").waitFor();
  const workspace = page.getByRole("combobox", { name: "Workspace" });
  assert.match(await workspace.innerText(), /OpenSana/);
  await workspace.click();
  await page.keyboard.press("Escape");
  assert.ok(await workspace.isVisible());
  await workspace.click();
  await page.getByRole("option", { name: "Acme / Billing API" }).click();
  await page.getByRole("alertdialog").getByText("/code/api").waitFor();
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await page.evaluate(() => { window.failSaved = true; });
  await connect.press("Enter");
  await page.getByText("The folders changed meanwhile.").waitFor();
  const handoff = "reconnectSaved local p2 /code/opensana 7:7 /code/api";
  assert.deepEqual(await events(), ["folder", handoff]);
  await page.evaluate(() => { window.failSaved = false; });
  await connect.press("Enter");
  await page.getByText("Saved on this Mac").waitFor({ state: "hidden" });
  assert.deepEqual(await events(), [handoff]);
  await focused(page, "Actions for Billing API");

  // Its turn still writes in the folder, so nothing is switched.
  const busy = await manage(t, { connections: { local: 1 }, profiles: [local] });
  await busy.menu("OpenSana Local").click(); await busy.choose("Reconnect…");
  await busy.page.getByRole("button", { name: "Connect", exact: true }).press("Enter");
  await busy.page.getByText("A thread is still running in this folder.", { exact: false }).waitFor();
  assert.deepEqual(await busy.events(), ["folder"]);

  // Nothing suggests a workspace for this one, and a wrong one would move that workspace's folder.
  const other = await manage(t, { profiles: [{ key: "local", name: "Scratch", url, projectId: "gone", paths: ["/code/scratch", "/code/notes"] }] });
  await other.menu("Scratch").click(); await other.choose("Reconnect…");
  await other.page.getByRole("button", { name: "Connect", exact: true }).press("Enter");
  await other.page.getByText("Choose a workspace first.").waitFor();
  assert.match(await other.page.getByRole("combobox", { name: "Workspace" }).innerText(), /Choose a workspace/);
  assert.deepEqual(await other.events(), ["folder"]);
  await other.page.keyboard.press("Escape");
  // With more folders Convoy can't tell which one a thread belongs to (#7).
  await other.menu("Scratch").click(); await other.choose("Change folder…");
  await other.page.getByText(/Existing threads stay in the current folder/).waitFor();
  await other.page.keyboard.press("Escape");
  await other.menu("Scratch").click(); await other.choose("Remove from Desktop…");
  await other.page.getByText("Remove Scratch from Desktop?").waitFor();
  const remove = other.page.getByRole("button", { name: "Remove from Desktop", exact: true });
  await other.page.evaluate(() => { window.failForget = true; });
  await remove.press("Enter");
  await other.page.getByText("No space left").waitFor();
  await other.page.evaluate(() => { window.failForget = false; });
  await remove.press("Enter");
  await other.page.getByText("Saved on this Mac").waitFor({ state: "hidden" });
  assert.equal(await other.page.evaluate(() => window.forgotten), "local");
  await focused(other.page, "Workspaces on this Mac");
});

// The resume test reads the local list. This one counts reads of the account, which come from the server (OS-3415).
test("running threads are read every 5 seconds on Overview only", async t => {
  const page = await settings(t, { clock: true, runs: 1 });
  await page.getByText("1 active").waitFor();
  const reads = async ms => {
    await page.evaluate(() => { window.reads = 0; });
    await page.clock.runFor(ms);
    return page.evaluate(() => window.reads);
  };
  assert.ok(await reads(20_000) >= 3);
  for (const tab of ["Workspaces", "Agents", "Preferences"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    const count = await reads(60_000);
    assert.ok(count <= 1, `${tab} read ${count} times in a minute`);
  }
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await reads(4_000);
  assert.ok(await reads(20_000) >= 3);
});

// No other test opens the default location (OS-3415).
test("the default location is set in Preferences, and folders of existing workspaces only in their menu", async t => {
  const { page, events } = await manage(t);
  assert.deepEqual([await page.getByText("Default location for new workspaces").count(), await page.getByText("Work folder").count()], [0, 0]);
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByText("/Users/me/Documents/Convoy", { exact: true }).waitFor();
  const about = page.getByText("Existing workspaces stay where they are.", { exact: false });
  assert.equal(await about.count(), 0);
  await page.getByRole("button", { name: "About the default location" }).click();
  await about.waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Change…", exact: true }).click();
  await page.waitForFunction(() => window.events.length > 0);
  assert.deepEqual(await events(), ["location /new"]);
});

// The default location test receives no limit refresh.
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

// The older profile test reconnects a saved folder. Only Connect workspace suggests a new one.
test("Connect workspace keeps failures and pause warnings inside its dialog", async t => {
  const personal = { ...accessible.at(-1), organizationName: "Personal", organizationSlug: "personal" };
  const { page } = await manage(t, {
    suggested: "/suggested",
    accessible: [...accessible, { ...personal, _id: "p6", name: "Stash" }, { ...personal, _id: "p7", name: "Daily Tasks" }],
  });
  const trigger = page.getByRole("button", { name: "Connect workspace" });
  const dialog = page.getByRole("dialog", { name: "Connect workspace" });
  const connect = dialog.getByRole("button", { name: "Connect", exact: true });
  await trigger.click();
  await dialog.waitFor();
  const organization = dialog.getByRole("combobox", { name: "Organization" });
  const workspace = dialog.getByRole("combobox", { name: "Workspace" });
  await organization.click();
  await page.getByRole("option", { name: "Personal" }).click();
  await workspace.click();
  assert.deepEqual(await page.getByRole("option").allInnerTexts(), ["Daily Tasks", "Stash"]);
  await page.keyboard.press("Escape");
  await connect.click();
  await dialog.getByText("Use Change to choose a folder for this project.").waitFor();
  await dialog.getByText("Change…").click();
  await dialog.getByText("/new").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  await connect.click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.added), { id: "p7", folder: "/new", identity: "7:7" });
  await trigger.press("Enter");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.textContent === "Connect workspace");

  const paused = await manage(t, { paused: true });
  await paused.page.getByText("Connect workspace").click();
  await paused.page.getByRole("dialog").getByText(/Resume Convoy/).waitFor();
  assert.equal(await paused.page.getByRole("combobox").count(), 1);
});
