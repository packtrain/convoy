import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runGitCredential } from "./command.js";
import { runGit, spaceGitEnv } from "../../lib/git/index.js";

const config = { convexUrl: "https://a.convex.cloud", apiKey: "sk_agent_ctx" };
const ask = (path: string, host = "github.com") => `protocol=https\nhost=${host}\npath=${path}\n\n`;

describe("convoy git-credential (OS-2687)", () => {
  it("answers get with a fresh token for the named repository, and stores nothing", async () => {
    const mint = vi.fn(async () => ({ token: "ghs_tok", expiresAt: 1_800_000_000_000 }));
    expect(await runGitCredential("get", ask("acme/app.git"), { config, mint })).toEqual({
      stdout: "username=x-access-token\npassword=ghs_tok\npassword_expiry_utc=1800000000\n", exitCode: 0,
    });
    expect(mint).toHaveBeenCalledWith(config.convexUrl, "sk_agent_ctx", { owner: "acme", name: "app" });
    // A read-only token says why on git's error output, so a refused push tells the member what to do (OS-2688).
    const readOnly = await runGitCredential("get", ask("acme/app.git"), { config, mint: async () => ({ token: "ghs_tok", readOnlyReason: "A worktree setup script can't push." }) });
    expect(readOnly).toEqual({ stdout: "username=x-access-token\npassword=ghs_tok\n", stderr: "warning: Convoy's token for acme/app is read only. A worktree setup script can't push.\n", exitCode: 0 });
    for (const operation of ["store", "erase"]) {
      expect(await runGitCredential(operation, ask("acme/app.git"), { config, mint })).toEqual({ stdout: "", exitCode: 0 });
    }
    expect(mint).toHaveBeenCalledTimes(1);
    // Git keeps the host's case and an explicit default port (CR pre-PR round 1 #18).
    for (const host of ["GitHub.com", "github.com:443"]) expect((await runGitCredential("get", ask("acme/app.git", host), { config, mint })).stdout).toContain("password=ghs_tok");
    // A token that would add a line to git's input is refused.
    await expect(runGitCredential("get", ask("acme/app.git"), { config, mint: async () => ({ token: "ghs_tok\nusername=x" }) })).rejects.toThrow("unexpected token");
  });

  it("stays out of other hosts and paths, and says why it has no token", async () => {
    const mint = vi.fn(async () => null);
    for (const input of [ask("acme/app.git", "gitlab.com"), ask("acme/app.git", "github.com:8443"), "protocol=http\nhost=github.com\npath=a/b\n"]) {
      expect(await runGitCredential("get", input, { config, mint })).toEqual({ stdout: "", exitCode: 0 });
    }
    expect(mint).not.toHaveBeenCalled();
    // A github.com path it can't read says so, instead of leaving git to fail on a disabled prompt (CR round 1 #15).
    expect(await runGitCredential("get", ask("acme"), { config, mint })).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("names no repository") });
    expect(await runGitCredential("get", ask("acme/app"), { config, mint })).toMatchObject({ stdout: "", exitCode: 1, stderr: expect.stringContaining("doesn't link it") });
    // Outside a Space's run: a personal key, or the agent credential with no context.
    for (const apiKey of ["sk_user_x", "sk_agent_"]) {
      expect(await runGitCredential("get", ask("acme/app"), { config: { ...config, apiKey }, mint })).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("only inside a team workspace") });
    }
    expect(mint).toHaveBeenCalledTimes(1);
  });

  // Git prints its own `fatal:` line after the helper's; runGit reports the first `error:` or `fatal:` line (CR round 3 #2).
  it("words every refusal as git's `error:` line, so the thread shows it instead of git's prompt failure", async () => {
    const refusals = await Promise.all([
      runGitCredential("get", ask("acme"), { config, mint: async () => null }),
      runGitCredential("get", ask("acme/app"), { config, mint: async () => null }),
      runGitCredential("get", ask("acme/app"), { config: { ...config, apiKey: "sk_user_x" }, mint: async () => null }),
    ]);
    const helperLine = refusals[1].stderr!.trim();
    for (const refusal of refusals) expect(refusal.stderr).toMatch(/^error: /);
    const git = runGit(tmpdir(), ["-c", `alias.fetchx=!printf '%s\\nfatal: could not read Username: terminal prompts disabled\\n' "${helperLine}" >&2; exit 128`, "fetchx"]);
    await expect(git).rejects.toThrow(helperLine);
  });

  it("reads git-lfs and trailing-slash paths as their repository", async () => {
    const mint = vi.fn(async () => ({ token: "ghs_tok" }));
    for (const path of ["acme/app.git/info/lfs", "acme/app/", "acme/app.git/info/lfs/objects/batch"]) {
      expect(await runGitCredential("get", ask(path), { config, mint })).toMatchObject({ exitCode: 0 });
    }
    expect(mint.mock.calls.map((call) => (call as unknown[])[2])).toEqual(Array(3).fill({ owner: "acme", name: "app" }));
  });

  it("keeps GIT_CONFIG entries the worker already had", () => {
    const env = spaceGitEnv("/bin/convoy", { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "false" });
    expect(env).toMatchObject({ GIT_CONFIG_COUNT: "4", GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: "" });
    expect(env).not.toHaveProperty("GIT_CONFIG_KEY_0");
  });

  // Team workspaces need isolation, which Windows lacks; the planted helpers are sh.
  it.skipIf(process.platform === "win32")("the Space's git environment asks only the helper for github.com, never a helper a config file planted", () => {
    const dir = mkdtempSync(join(tmpdir(), "git-credential-"));
    const log = join(dir, "log");
    // A run planted `store`-like helpers in HOME; a gitlab login stays.
    writeFileSync(join(dir, ".gitconfig"), `[credential]\n\thelper = "!f() { echo planted-$1 >> '${log}'; }; f"\n[credential "https://github.com"]\n\thelper = "!f() { echo planted-github-$1 >> '${log}'; }; f"\n`);
    const helper = join(dir, "convoy helper");
    writeFileSync(helper, `#!/bin/sh\necho "$1-$2 $(grep path=)" >> '${log}'\necho username=x-access-token\necho password=ghs_tok\n`, { mode: 0o755 });
    // The child's own baseline, so git config the test runner inherited doesn't leak in (CR round 3 #4).
    const base = { PATH: process.env.PATH ?? "", HOME: dir };
    const env = { ...base, ...spaceGitEnv(helper, base) };
    const git = (args: string[], input: string) => execFileSync("git", args, { env, input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] });
    expect(git(["credential", "fill"], ask("acme/app.git"))).toContain("password=ghs_tok");
    git(["credential", "approve"], `${ask("acme/app.git").trimEnd()}\nusername=x-access-token\npassword=ghs_tok\n\n`);
    expect(() => git(["credential", "fill"], "protocol=https\nhost=gitlab.com\n\n")).toThrow();
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["git-credential-get path=acme/app.git", "git-credential-store path=acme/app.git", "planted-get"]);
  });
});
