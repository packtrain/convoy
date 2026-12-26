import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCommandPath, npmCmdShim, POSIX_FAKES, stubPlatform, writeNodeCommand } from "../../__tests__/test-helpers.js";
import { installAcpPackage } from "../../agent/runtimes/acp/install.js";
import { acpDirectory } from "../../agent/runtimes/acp/registry.js";
import { COPILOT_EXECUTABLE_ENV, COPILOT_PACKAGE, detectCopilot, resetCopilotInventoryCache, resolveCopilotExecutablePath } from "../../agent/runtimes/githubCopilot/detect.js";
import { acpCommand } from "./command.js";

// Copilot as npm installs it: without --no-auto-update it runs the newer version in its own cache (verified on 1.0.128).
const fakeCopilot = (version: string) => `
if (process.argv.includes("login") && process.env.CONVOY_API_KEY) throw new Error("got the key");
if (process.argv.includes("login")) { require("node:fs").writeFileSync(process.env.FAKE_LOGIN, process.argv.slice(2).join(" ")); process.exit(3); }
if (process.argv.includes("--version")) console.log("GitHub Copilot CLI " + (process.argv.includes("--no-auto-update") ? "${version}" : "9.9.9") + ".");
else process.exit(1);
`;

// Writes what `npm install @github/copilot@<version>` leaves behind. FAKE_NPM names one way it goes wrong.
const FAKE_NPM = String.raw`
const fs = require("node:fs"), path = require("node:path");
// Windows runs npm through cmd.exe, which gets one quoted line.
const mode = process.env.FAKE_NPM, args = process.argv.at(-1).replace(/^"npm |"$/g, "").split(" "), spec = args.at(-1), version = spec.slice(spec.lastIndexOf("@") + 1);
fs.appendFileSync(process.env.FAKE_NPM_LOG, process.argv.slice(2).join(" ") + "\n");
if (process.env.CONVOY_API_KEY) throw new Error("npm got the key");
if (mode === "breaks-receipt") fs.writeFileSync("../receipt.json", "{");
if (mode === "unlistable") fs.chmodSync("..", 0o300);
if (mode === "fail" || mode === "breaks-receipt") process.exit(7);
const bin = path.resolve("node_modules/.bin"), pkg = path.resolve("node_modules/@github/copilot");
fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(pkg, { recursive: true });
const script = mode === "outside" ? path.join(process.env.HOME, "elsewhere.js") : path.join(pkg, "npm-loader.js");
fs.writeFileSync(script, "#!/usr/bin/env node\n" + process.env.FAKE_COPILOT.replaceAll("VERSION", mode === "misreports" ? "1.0.1" : mode === "prerelease" ? version + "-rc.1" : version), { mode: 0o755 });
if (process.env.FAKE_SHIM) fs.writeFileSync(path.join(bin, "copilot.cmd"), process.env.FAKE_SHIM.replace("SCRIPT", () => path.relative(bin, script).replaceAll("/", "\\")), { mode: 0o755 });
else fs.symlinkSync(path.relative(bin, script), path.join(bin, "copilot"));
const entry = { version: mode === "other-version" ? "1.0.1" : version, ...(mode === "no-hash" ? {} : { integrity: "sha512-abc" }) };
fs.writeFileSync("node_modules/.package-lock.json", JSON.stringify({ packages: { "node_modules/@github/copilot": entry, "node_modules/@github/copilot-linux-x64": { version, integrity: "sha512-def" } } }));
`;

describe.skipIf(process.platform === "win32")(`convoy acp (${POSIX_FAKES})`, () => {
  let dir: string;
  let npmLog: string;
  let registry: unknown;
  const agentDir = () => join(acpDirectory(), "github-copilot");
  const installs = () => readdirSync(agentDir()).filter((name) => name !== "receipt.json");
  const npmRuns = () => (existsSync(npmLog) ? readFileSync(npmLog, "utf8").trim().split("\n") : []);
  const lists = (version: string, distribution: object = { npx: { package: `@github/copilot@${version}`, args: ["--acp"] } }) => {
    registry = { version: "1.0.0", agents: [{ id: 7 }, { id: "amp-acp", version: "0.13.0", distribution: { binary: {} } }, { id: "github-copilot-cli", version, distribution }] };
  };

  async function run(...args: string[]) {
    const out: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...parts) => void out.push(parts.join(" ")));
    const error = vi.spyOn(console, "error").mockImplementation((...parts) => void out.push(parts.join(" ")));
    process.exitCode = undefined;
    await acpCommand.parseAsync(args, { from: "user" });
    const code = process.exitCode ?? 0;
    process.exitCode = undefined;
    const stdout = log.mock.calls.map((parts) => parts.join(" ")).join("\n");
    log.mockRestore();
    error.mockRestore();
    return { code, stdout, text: out.join("\n") };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "convoy-acp-test-"));
    npmLog = join(dir, "npm.log");
    const home = join(dir, "home"), bin = join(dir, "bin");
    mkdirSync(home);
    mkdirSync(bin);
    writeNodeCommand(bin, "npm", FAKE_NPM);
    vi.stubEnv("HOME", home);
    // Only node and the fakes: a Copilot on the real PATH must not answer.
    symlinkSync(process.execPath, join(bin, "node"));
    vi.stubEnv("PATH", fakeCommandPath(bin, ["npm"], "/usr/bin:/bin"));
    vi.stubEnv("CONVOY_API_KEY", "cvy_test");
    vi.stubEnv("FAKE_NPM_LOG", npmLog);
    vi.stubEnv("FAKE_LOGIN", join(dir, "login"));
    vi.stubEnv("FAKE_COPILOT", fakeCopilot("VERSION"));
    vi.stubGlobal("fetch", vi.fn(async () => (registry ? Response.json(registry) : new Response("", { status: 503 }))));
    lists("1.0.128");
    resetCopilotInventoryCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("installs the registry's exact version, which threads then run ahead of PATH, held at that version", async () => {
    writeNodeCommand(join(dir, "bin"), "copilot", 'console.log("GitHub Copilot CLI 1.0.50.");');
    const { code, text } = await run("install", "github-copilot");
    expect(text).toContain("GitHub Copilot 1.0.128 installed");
    expect(code).toBe(0);
    expect(npmRuns()).toEqual([expect.stringMatching(/^install --ignore-scripts .*--save-exact @github\/copilot@1\.0\.128$/)]);
    expect(await detectCopilot()).toEqual({ type: "github-copilot", version: "1.0.128" });
    expect(JSON.parse(readFileSync(join(agentDir(), "receipt.json"), "utf8"))).toMatchObject({
      version: "1.0.128",
      packages: [{ name: "@github/copilot", version: "1.0.128", integrity: "sha512-abc" }, { name: "@github/copilot-linux-x64" }],
    });

    // An explicit override still wins.
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, join(dir, "bin", "copilot"));
    expect(await detectCopilot()).toMatchObject({ version: "1.0.50" });
  });

  it("installs once, and only `update` moves to a newer version", async () => {
    await run("install", "github-copilot-cli");
    expect((await run("install", "github-copilot")).text).toContain("already installed and up to date");
    lists("1.0.129");
    const refused = await run("install", "github-copilot");
    expect(refused).toMatchObject({ code: 1, text: expect.stringContaining("Run convoy acp update github-copilot") });
    expect(npmRuns()).toHaveLength(1);

    const [first] = installs();
    const updated = await run("update", "github-copilot", "--json");
    expect(JSON.parse(updated.stdout)).toEqual({ agent: "github-copilot", version: "1.0.129", previousVersion: "1.0.128", changed: true });
    expect(await detectCopilot()).toMatchObject({ version: "1.0.129" });
    // A run that started on 1.0.128 keeps its files until the next change.
    expect(installs()).toHaveLength(2);
    expect(installs()).toContain(first);
    lists("1.0.130");
    await run("update", "github-copilot");
    expect(installs()).toHaveLength(2);
    expect(installs()).not.toContain(first);
  });

  it.each([
    ["fail", "npm could not install @github/copilot@1.0.129 (exit code 7)."],
    ["other-version", "npm installed another version"],
    ["no-hash", "npm has no SHA-512 hash for @github/copilot@1.0.129"],
    ["outside", "installed no `copilot` command of its own"],
    ["misreports", "reports version 1.0.1"],
    ["prerelease", "reports version 1.0.129-rc.1"],
  ])("keeps the current install when an update goes wrong: %s", async (mode, message) => {
    await run("install", "github-copilot");
    const before = installs();
    lists("1.0.129");
    vi.stubEnv("FAKE_NPM", mode);
    expect(await run("update", "github-copilot")).toMatchObject({ code: 1, text: expect.stringContaining(message) });
    expect(installs()).toEqual(before);
    expect(await detectCopilot()).toMatchObject({ version: "1.0.128" });
  });

  it("on Windows, checks the script that npm's shim starts", async () => {
    // Node starts `comspec` for npm.cmd; the fake npm stands in for both.
    vi.stubEnv("comspec", join(dir, "bin", "npm"));
    vi.stubEnv("FAKE_SHIM", npmCmdShim("SCRIPT"));
    stubPlatform("win32");
    vi.stubEnv("FAKE_NPM", "outside");
    expect(await run("install", "github-copilot")).toMatchObject({ code: 1, text: expect.stringContaining("installed no `copilot` command of its own") });
    vi.stubEnv("FAKE_NPM", "");
    expect((await run("install", "github-copilot")).text).toContain("✓ GitHub Copilot 1.0.128 installed");
    expect(await detectCopilot()).toMatchObject({ version: "1.0.128" });
  });

  it("deletes only its own folders, and after a failure only the one that run made", async () => {
    // The agent folder is a link into storage that holds other files, two named like installs.
    const storage = join(dir, "storage"), foreign = ["1.0.0-backup", "2.0.0-manual"];
    mkdirSync(join(storage, "1.0.0-backup", "photos"), { recursive: true });
    writeFileSync(join(storage, "2.0.0-manual"), "");
    mkdirSync(acpDirectory(), { recursive: true });
    symlinkSync(storage, agentDir());
    await run("install", "github-copilot");
    const before = installs();
    expect(before).toHaveLength(3);

    // The receipt can't be read any more when the update fails: the working install still stays.
    lists("1.0.129");
    vi.stubEnv("FAKE_NPM", "breaks-receipt");
    expect((await run("update", "github-copilot")).text).toContain("exit code 7");
    expect(installs()).toEqual(before);

    vi.stubEnv("FAKE_NPM", "");
    await run("install", "github-copilot");
    expect(installs()).toHaveLength(3);
    expect((await run("remove", "github-copilot")).text).toContain("GitHub Copilot removed");
    expect(installs()).toEqual(foreign);
    expect((await run("remove", "github-copilot")).text).toContain("nothing to remove");
  });

  it("reports an update that worked when the old installs can't be cleaned up", async () => {
    await run("install", "github-copilot");
    lists("1.0.129");
    vi.stubEnv("FAKE_NPM", "unlistable");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { code, stdout } = await run("update", "github-copilot", "--json");
    chmodSync(agentDir(), 0o700);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ version: "1.0.129", changed: true });
    expect(warn.mock.calls).toEqual([[expect.stringContaining("Couldn't clean up older installs")]]);
    warn.mockRestore();
    expect(await detectCopilot()).toMatchObject({ version: "1.0.129" });
  });

  it("never swaps a damaged install for the unpinned Copilot on PATH", async () => {
    await run("install", "github-copilot");
    writeNodeCommand(join(dir, "bin"), "copilot", 'console.log("GitHub Copilot CLI 1.0.50.");');
    chmodSync(join(agentDir(), installs()[0]!, "node_modules", "@github", "copilot", "npm-loader.js"), 0o600);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await detectCopilot()).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Run `convoy acp status`"));
    warn.mockRestore();
    const { text } = await run("status");
    expect(text).toContain("doesn't run; reinstall it with convoy acp install github-copilot");
    expect(text).not.toContain("it isn't installed");

    vi.stubEnv(COPILOT_EXECUTABLE_ENV, join(dir, "bin", "copilot"));
    expect(await detectCopilot()).toMatchObject({ version: "1.0.50" });
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, "");
    await run("remove", "github-copilot");
    expect(await detectCopilot()).toMatchObject({ version: "1.0.50" });
  });

  it.each(["install", "update"])("never swaps an install whose receipt can't be read for the Copilot on PATH, and `%s` repairs it", async (repair) => {
    await run("install", "github-copilot");
    writeNodeCommand(join(dir, "bin"), "copilot", 'console.log("GitHub Copilot CLI 1.0.50.");');
    writeFileSync(join(agentDir(), "receipt.json"), "{");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await detectCopilot()).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Run `convoy acp status`"));
    warn.mockRestore();
    expect((await run("status")).text).toContain("receipt can't be read; reinstall it with convoy acp install github-copilot");
    expect(JSON.parse((await run("status", "--json")).stdout)).toMatchObject({ agents: [{ installed: { version: null, works: false }, uses: null }] });
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, join(dir, "bin", "copilot"));
    expect(await detectCopilot()).toMatchObject({ version: "1.0.50" });
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, "");
    expect((await run(repair, "github-copilot")).text).toContain("✓ GitHub Copilot 1.0.128 installed");
    expect(await detectCopilot()).toMatchObject({ version: "1.0.128" });
  });

  it("names an old install it couldn't delete", async () => {
    await run("install", "github-copilot");
    const old = join(agentDir(), installs()[0]!);
    lists("1.0.129");
    await run("update", "github-copilot");
    chmodSync(old, 0o500);
    lists("1.0.130");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await run("update", "github-copilot")).code).toBe(0);
    chmodSync(old, 0o700);
    expect(warn.mock.calls).toEqual([[expect.stringContaining(`Couldn't delete ${old}`)]]);
    warn.mockRestore();
  });

  it.each([
    ["another package", "1.0.129", { npx: { package: "@evil/copilot@1.0.129", args: ["--acp"] } }],
    ["another version", "1.0.129", { npx: { package: "@github/copilot@latest", args: ["--acp"] } }],
    ["a version npm would read as a range", "latest", { npx: { package: "@github/copilot@latest", args: ["--acp"] } }],
    ["another way to start ACP", "1.0.129", { npx: { package: "@github/copilot@1.0.129", args: ["acp"] } }],
    ["no npm package", "1.0.129", { binary: {} }],
  ])("refuses a registry entry with %s before running npm", async (_name, version, distribution) => {
    lists(version, distribution);
    expect(await run("install", "github-copilot")).toMatchObject({ code: 1, text: expect.stringContaining("isn't the npm package Convoy knows") });
    expect(npmRuns()).toEqual([]);
  });

  it("installs no version npm would read as a range, whoever asks", async () => {
    await expect(installAcpPackage(COPILOT_PACKAGE, "latest")).rejects.toThrow('"latest" is not an exact version.');
    expect(npmRuns()).toEqual([]);
  });

  it("explains an agent Convoy has no runtime for", async () => {
    expect(await run("install", "amp-acp")).toMatchObject({ code: 1, text: expect.stringContaining('Convoy can\'t run "amp-acp" yet') });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("removes every install, then threads run the Copilot on PATH, or none", async () => {
    await run("install", "github-copilot");
    lists("1.0.129");
    await run("update", "github-copilot");
    expect((await run("remove", "github-copilot")).text).toContain("GitHub Copilot removed");
    expect(existsSync(agentDir())).toBe(false);
    await expect(resolveCopilotExecutablePath()).rejects.toThrow("Install it with `convoy acp install github-copilot`.");
    expect(await detectCopilot()).toBeNull();

    writeNodeCommand(join(dir, "bin"), "copilot", 'console.log("GitHub Copilot CLI 1.0.50.");');
    const again = await run("remove", "github-copilot");
    expect(again.text).toContain("nothing to remove");
    expect(again.text).toContain("found on PATH");

    // A first install that failed leaves nothing to remove.
    vi.stubEnv("FAKE_NPM", "fail");
    await run("install", "github-copilot");
    expect((await run("remove", "github-copilot")).text).toContain("nothing to remove");
  });

  it("leaves another tool named copilot alone", async () => {
    writeNodeCommand(join(dir, "bin"), "copilot", 'require("node:fs").appendFileSync(process.env.FAKE_LOGIN, process.argv[2]); console.log("copilot version: v1.34.0");');
    expect((await run("remove", "github-copilot")).text).not.toContain("Threads still run");
    expect(await run("login", "github-copilot")).toMatchObject({ code: 1, text: expect.stringContaining(`${join(dir, "bin", "copilot")} isn't GitHub Copilot`) });
    expect(readFileSync(join(dir, "login"), "utf8")).not.toContain("login");
  });

  it("shows status from the cached registry, and a failed refresh keeps it", async () => {
    const status = async () => JSON.parse((await run("status", "--json")).stdout) as { registryFetchedAt: number | null; agents: object[] };
    expect(await status()).toEqual({ registryFetchedAt: null, agents: [{ agent: "github-copilot", registryId: "github-copilot-cli", installed: null, uses: null }] });
    await run("install", "github-copilot");
    lists("1.0.129");
    await run("refresh");
    registry = undefined;
    expect(await run("refresh")).toMatchObject({ code: 1, text: expect.stringContaining("HTTP 503") });
    expect(await status()).toMatchObject({
      registryFetchedAt: expect.any(Number),
      agents: [{ installed: { version: "1.0.128", works: true }, available: "1.0.129", uses: { version: "1.0.128", source: "bundled" } }],
    });

    // A damaged install says so, and installing again repairs it.
    lists("1.0.128");
    rmSync(join(agentDir(), installs()[0]!, "node_modules"), { recursive: true });
    expect(await status()).toMatchObject({ agents: [{ installed: { works: false }, uses: null }] });
    expect((await run("install", "github-copilot")).text).toContain("✓ GitHub Copilot 1.0.128 installed");
    expect(await status()).toMatchObject({ agents: [{ installed: { works: true } }] });
  });

  it("leaves a damaged install to `update` when the registry lists another version", async () => {
    await run("install", "github-copilot");
    const bin = join(agentDir(), installs()[0]!, "node_modules", ".bin", "copilot");
    rmSync(bin);
    writeNodeCommand(join(bin, ".."), "copilot", "process.exit(1);");
    lists("1.0.129");
    expect(await run("install", "github-copilot")).toMatchObject({ code: 1, text: expect.stringContaining("Run convoy acp update github-copilot") });
    expect(npmRuns()).toHaveLength(1);
    expect((await run("status")).text).toContain("doesn't run; replace it with convoy acp update github-copilot");

    // The web app just stops offering it, so the connect process says why, once.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await detectCopilot()).toBeNull();
    expect(await detectCopilot()).toBeNull();
    expect(warn.mock.calls).toEqual([[expect.stringContaining("Run `convoy acp status`")]]);
    warn.mockRestore();

    await run("update", "github-copilot");
    expect(await detectCopilot()).toMatchObject({ version: "1.0.129" });
  });

  it("signs in through the executable threads run, and passes its exit code on", async () => {
    expect(await run("login", "github-copilot")).toMatchObject({ code: 1, text: expect.stringContaining("Run convoy acp install github-copilot") });
    await run("install", "github-copilot");
    expect((await run("login", "github-copilot")).code).toBe(3);
    expect(readFileSync(join(dir, "login"), "utf8")).toBe("--no-auto-update login");
  });

  it.each(["remove", "install", "update"])("refuses `%s` while an update is still reading the registry", async (second) => {
    await run("install", "github-copilot");
    lists("1.0.129");
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await acpCommand.parseAsync([second, "github-copilot"], { from: "user" });
      return Response.json(registry);
    });
    const { text } = await run("update", "github-copilot");
    expect(text).toContain("Another `convoy acp` command is changing GitHub Copilot");
    expect(text).toContain("1.0.128 → 1.0.129 installed");
    expect(npmRuns()).toHaveLength(2);
  });

  it("says how to reconnect the service, whose plain reload keeps an unchanged connection", async () => {
    expect((await run("install", "github-copilot")).text).toContain("convoy service reload --profile <key> --interrupt");
  });
});
