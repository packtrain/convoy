import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, realpath, mkdir, cp, rename, symlink } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { GitCommandError, runGit } from "./exec.js";
import { buildDefaultWorktreePath, createWorktree, inspectWorktreeMoveTarget, listWorktrees, parseWorktreeList, removeWorktree, resolveExecutionWorkspace, restoreSavedChanges, saveWorktreeChanges, savedChangesRef, worktreeMatchesSave } from "./worktrees.js";
import { dedupeBranchRefs } from "../../agent/app/worktree-op-processor.js";
import { captureRunBaseline, captureRunChanges } from "./checkpoint.js";
import { resolveWorkspacePath } from "../../commands/setup/prompts.js";

vi.mock("./exec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./exec.js")>();
  return { ...actual, runGit: vi.fn(actual.runGit) };
});

describe("execution workspace recovery (real git)", () => {
  let parent: string;
  let checkout: string;
  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), "convoy-workspace-test-"));
    checkout = join(parent, "checkout");
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    await runGit(parent, ["worktree", "add", "-b", "feature", checkout]);
  });
  afterEach(() => rm(parent, { recursive: true, force: true }));

  async function savedWorktree() {
    const spec = { parentPathId: "parent", parentPath: parent, branch: "feature", status: "created" as const };
    const identity = await resolveExecutionWorkspace(checkout, spec);
    return { ...spec, repositoryId: identity.repositoryId, worktreeId: identity.worktreeId };
  }

  it("gives worktree removal minutes, not the default 30s, to delete node_modules", async () => {
    await removeWorktree({ parentPath: parent, worktreePath: checkout });
    const call = vi.mocked(runGit).mock.calls.find(([, args]) => args[1] === "remove");
    expect(call?.[2]?.timeoutMs).toBeGreaterThanOrEqual(10 * 60_000);
    expect((await listWorktrees(parent)).map((wt) => wt.path)).not.toContain(checkout);
  });

  it("accepts a configured repository subdirectory and falls back to it", async () => {
    const subdir = join(parent, "app");
    await mkdir(subdir);
    const spec = { parentPath: subdir };
    const resolved = await resolveExecutionWorkspace(checkout, spec);
    expect(resolved.path).toBe(checkout);
    await runGit(parent, ["worktree", "remove", checkout]);
    expect(await resolveExecutionWorkspace(checkout, { ...spec, ...resolved }))
      .toMatchObject({ path: subdir, branch: "main" });
  });

  it("falls back to the parent when a removed worktree's folder is recreated outside Git", async () => {
    const outside = await mkdtemp(join(tmpdir(), "convoy-leftover-test-"));
    const leftover = join(outside, "feature-2");
    try {
      await runGit(parent, ["worktree", "add", "-b", "feature-2", leftover]);
      const saved = await resolveExecutionWorkspace(leftover, { parentPath: parent });
      await runGit(parent, ["worktree", "remove", leftover]);
      // A dev server still running from the worktree rewrites its cache.
      await mkdir(join(leftover, "apps/docs/.vite/deps"), { recursive: true });
      expect(await resolveExecutionWorkspace(leftover, { parentPath: parent, ...saved }))
        .toMatchObject({ path: parent, branch: "main" });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("keeps a healthy checkout usable when Git metadata is restored onto new inodes", async () => {
    const saved = await savedWorktree();
    const original = join(parent, ".git");
    const copy = join(parent, "git-copy");
    await cp(original, copy, { recursive: true });
    await rm(original, { recursive: true });
    await rename(copy, original);
    expect(await resolveExecutionWorkspace(checkout, saved))
      .toMatchObject({ path: checkout, repositoryId: saved.repositoryId, worktreeId: saved.worktreeId });
  });

  it("finds a moved worktree by its identity after its branch changes", async () => {
    const saved = await savedWorktree();
    await runGit(checkout, ["switch", "-c", "renamed"]);
    const moved = join(parent, "moved");
    await runGit(parent, ["worktree", "move", checkout, moved]);
    expect(await resolveExecutionWorkspace(checkout, saved)).toMatchObject({ path: await realpath(moved), branch: "renamed", worktreeId: saved.worktreeId });
  });

  it("uses the parent's actual branch without changing its uncommitted files", async () => {
    const saved = await savedWorktree();
    await runGit(parent, ["worktree", "remove", checkout]);
    await runGit(parent, ["switch", "-c", "review"]);
    await writeFile(join(parent, "notes.txt"), "keep this");
    expect(await resolveExecutionWorkspace(checkout, saved)).toMatchObject({ path: parent, branch: "review" });
    expect(await readFile(join(parent, "notes.txt"), "utf8")).toBe("keep this");
  });

  it("rejects a replacement repository at the same parent path", async () => {
    const saved = await savedWorktree();
    await rm(parent, { recursive: true, force: true });
    await runGit(tmpdir(), ["init", "-b", "main", parent]);
    await expect(resolveExecutionWorkspace(checkout, saved)).rejects.toThrow("no longer matches");
  });

  it("rejects another checkout placed at the original path", async () => {
    const saved = await savedWorktree();
    await runGit(parent, ["worktree", "move", checkout, join(parent, "moved")]);
    await runGit(parent, ["worktree", "add", "-b", "other", checkout]);
    await expect(resolveExecutionWorkspace(checkout, saved)).rejects.toThrow("replaced by another checkout");
  });

  // The setup above has no remote; this one fetches from a bare one, as a Space's worktree does.
  it("a worktree from origin fetches with no prompt and the caller's fetch environment (OS-2687)", async () => {
    const remote = join(parent, "remote.git");
    await runGit(parent, ["clone", "--bare", parent, remote]);
    await runGit(parent, ["remote", "add", "origin", remote]);
    const created = await createWorktree({ parentPath: parent, branch: "fresh", baseRef: "main", startFromOrigin: true, fetchEnv: { CONVOY_THREAD_CONTEXT: "ctx" } });
    expect(created.baseRef).toBe("origin/main");
    const fetch = vi.mocked(runGit).mock.calls.find(([, args]) => args[0] === "fetch");
    expect(fetch?.[2]?.env).toEqual({ GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", CONVOY_THREAD_CONTEXT: "ctx" });
    await rm(dirname(created.path), { recursive: true, force: true });
  });

  it("lists only worktrees whose directory exists on this machine", async () => {
    await runGit(parent, ["worktree", "add", "-b", "locked", join(parent, "locked")]);
    await runGit(parent, ["worktree", "lock", join(parent, "locked")]);
    await rm(checkout, { recursive: true });
    await rm(join(parent, "locked"), { recursive: true });
    expect((await listWorktrees(parent)).map((wt) => wt.branch)).toEqual(["main"]);
  });

  it("reports git's fatal line, not its progress line, when a leftover folder blocks a new worktree", async () => {
    await runGit(parent, ["branch", "leftover"]);
    const leftover = buildDefaultWorktreePath(parent, "leftover");
    await mkdir(join(leftover, ".vite"), { recursive: true });
    try {
      await expect(createWorktree({ parentPath: parent, branch: "leftover" })).rejects.toThrow(/^fatal: .* already exists$/);
    } finally {
      await rm(dirname(leftover), { recursive: true, force: true });
    }
  });

  it("names the missing directory instead of reporting git as missing", async () => {
    await expect(runGit(join(parent, "missing"), ["status"])).rejects.toThrow(`Working directory does not exist: ${join(parent, "missing")}`);
  });

  it("does not guess a parent for ordinary missing paths", async () => {
    await expect(resolveExecutionWorkspace(join(parent, "missing"))).rejects.toThrow("No verified parent");
  });

  it("rejects missing parents and legacy parents with a changed remote", async () => {
    const saved = await savedWorktree();
    await expect(resolveExecutionWorkspace(checkout, { ...saved, parentPath: join(parent, "missing") })).rejects.toThrow("parent checkout is unavailable");
    await expect(resolveExecutionWorkspace(checkout, { ...saved, repositoryId: undefined, parentGitRemoteUrl: "https://example.com/original.git" })).rejects.toThrow("Git remote no longer matches");
  });

  it("accepts a legacy parent whose remote is the same repo under another URL form", async () => {
    const saved = await savedWorktree();
    await runGit(parent, ["remote", "add", "origin", "git@github-personal:packtrain/convoy.git"]);
    await runGit(parent, ["config", "url.https://github.com/.insteadOf", "git@github-personal:"]);
    await expect(resolveExecutionWorkspace(checkout, { ...saved, repositoryId: undefined, parentGitRemoteUrl: "git@github-personal:packtrain/convoy.git" }))
      .resolves.toMatchObject({ path: checkout });
    await expect(resolveExecutionWorkspace(checkout, { ...saved, repositoryId: undefined, parentGitRemoteUrl: "git@github.com:packtrain/other.git" }))
      .rejects.toThrow("Git remote no longer matches");
  });
});

// Closest: "execution workspace recovery (real git)", whose parent is spelled as on disk; these need an alias.
describe("createWorktree and removeWorktree through an aliased parent (real git)", () => {
  let root: string;
  let real: string;
  let repo: string;
  /** Another spelling of a path: on Windows lower-cased, drive letter too, with forward slashes. */
  const alias = (path: string) => process.platform === "win32" ? path.toLowerCase().replaceAll("\\", "/") : path;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "convoy-alias-test-"));
    real = join(root, "real ü 日");
    await mkdir(real);
    // Git prints the resolved path. Windows 26H2 won't traverse a standard user's junction ("untrusted mount point").
    const linked = process.platform === "win32" ? join(real, "demo Repo") : join(root, "link", "demo Repo");
    if (process.platform !== "win32") await symlink(real, join(root, "link"));
    await runGit(root, ["init", "-b", "main", linked]);
    await runGit(linked, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    repo = alias(linked);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const listed = async (branch: string) => (await listWorktrees(repo)).find((wt) => wt.branch === branch)?.path;

  it("creates <repo>-worktrees/<branch> at the path discovery lists, then reuses it", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    expect(created).toEqual({ path: await listed("feat/x"), reused: false, baseRef: "main" });
    expect(created.path).toBe(normalize(created.path));
    expect(created.path).toBe(realpathSync.native(join(real, "demo Repo-worktrees", "feat-x")));
    expect(await createWorktree({ parentPath: repo, branch: "feat/x" })).toEqual({ path: created.path, reused: true });
  });

  // Closest is the one above; here someone moved the worktree, and Git still lists its old place (CR OS-3359 round 3 #3).
  it("reuses no other folder in a moved worktree's place", async () => {
    const { path } = await createWorktree({ parentPath: repo, branch: "feat/x" });
    await rename(path, `${path}-moved`);
    await runGit(root, ["init", path]);
    await expect(createWorktree({ parentPath: repo, branch: "feat/x" })).rejects.toThrow("no worktree of this repository any more");
    // Another branch's worktree of the same repository (CR OS-3359 round 4 #3).
    const other = await createWorktree({ parentPath: repo, branch: "feat/other" });
    await rm(path, { recursive: true, force: true });
    await rename(other.path, path);
    await expect(createWorktree({ parentPath: repo, branch: "feat/x" })).rejects.toThrow("no worktree of this repository any more");
  });

  it("fetches origin's branch when baseRef already names it as origin/<branch>", async () => {
    await runGit(root, ["init", "--bare", "-b", "main", join(root, "origin.git")]);
    await runGit(repo, ["remote", "add", "origin", join(root, "origin.git")]);
    await runGit(repo, ["push", "-q", "origin", "main"]);
    const created = await createWorktree({ parentPath: repo, branch: "feat/o", baseRef: "origin/main", startFromOrigin: true });
    expect(created.baseRef).toBe("origin/main");
  });

  // Closest is the one above, whose repository has no submodule.
  it("starts when the new commits move a submodule Git can't reach (OS-3487)", async () => {
    const git = (cwd: string, ...args: string[]) => runGit(cwd, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "protocol.file.allow=always", ...args]);
    const [origin, library, other] = ["origin.git", "library", "other"].map((name) => join(root, name)) as [string, string, string];
    await git(root, "init", "-q", "-b", "main", library);
    await git(library, "commit", "-q", "--allow-empty", "-m", "one");
    await git(repo, "submodule", "--quiet", "add", library, "library");
    await git(repo, "commit", "-q", "-m", "add the submodule");
    await git(root, "clone", "-q", "--bare", repo, origin);
    await git(repo, "remote", "add", "origin", origin);
    // Someone else moves the submodule, and its remote goes away.
    await git(root, "clone", "-q", "--recurse-submodules", origin, other);
    await git(join(other, "library"), "commit", "-q", "--allow-empty", "-m", "two");
    await git(other, "commit", "-qam", "move the submodule");
    await git(other, "push", "-q", "origin", "main");
    await rename(library, `${library}-gone`);

    const created = await createWorktree({ parentPath: repo, branch: "feat/o", baseRef: "main", startFromOrigin: true });
    expect((await git(created.path, "log", "-1", "--format=%s")).stdout.trim()).toBe("move the submodule");
  });

  // Closest: "forgets nothing when the fetch fails for another reason" below, whose local remote can't fail these ways.
  describe("why the base branch couldn't be fetched (OS-3401)", () => {
    const NETWORK = "Git couldn't reach the remote\nCheck the network connection on this thread's machine, then Retry.\n";
    const SIGN_IN = "Git has no access to the remote\nSign in to Git on this thread's machine with an account that can read this repository, then Retry.\n";
    const CONNECTION = "Git has no access to the remote\nCheck this repository's GitHub connection in the project's Integrations settings, then Retry.\n";
    const SSH_FATAL = "fatal: Could not read from remote repository.";
    const failure = async (remote: string, team?: boolean) => {
      await runGit(repo, ["config", "credential.helper", ""]);
      await runGit(repo, ["remote", "add", "origin", remote]);
      vi.mocked(runGit).mockClear();
      return createWorktree({ parentPath: repo, branch: "feat/new", baseRef: "main", startFromOrigin: true, team })
        .then(() => "started", (error: Error) => error.message);
    };
    /** How often the last start ran the fetch: twice only after a dropped connection (OS-3487). */
    const fetches = () => vi.mocked(runGit).mock.calls.filter(([, args]) => args[0] === "fetch").length;
    const withFetch = async (fetch: (args: string[]) => Promise<never>, run: () => Promise<void>) => {
      const real = vi.mocked(runGit).getMockImplementation()!;
      vi.mocked(runGit).mockImplementation((cwd, args, options) => args[0] === "fetch" ? fetch(args) : real(cwd, args, options));
      try { await run(); } finally { vi.mocked(runGit).mockImplementation(real); }
    };
    /** Git runs this instead of ssh: it prints what ssh or the host would, and fails. */
    const sshPrints = (line: string) => runGit(repo, ["config", "core.sshCommand", `echo "${line}" >&2; exit 255;`]);

    it.each([
      ["ssh: Could not resolve hostname github.com: Name or service not known", NETWORK, 1],
      ["ssh: connect to host github.com port 22: Connection timed out", NETWORK, 1],
      ["Connection closed by 140.82.121.4 port 22", NETWORK, 2],
      ["Connection to github.com closed by remote host.", NETWORK, 2],
      ["git@github.com: Permission denied (publickey).", SIGN_IN, 1],
      ["ERROR: Repository not found.", SIGN_IN, 1],
    ])("over SSH, reads the line above git's shared fatal one: %s", async (line, copy, tries) => {
      await sshPrints(line);
      expect(await failure("git@github.com:packtrain/convoy.git")).toBe(`${copy}${line}\n${SSH_FATAL}`);
      expect(fetches()).toBe(tries);
    });

    // Closest is the one above, whose remote never answers.
    it("starts when only the first connection drops (OS-3487)", async () => {
      const origin = join(root, "origin.git");
      await runGit(root, ["clone", "-q", "--bare", repo, origin]);
      // Without it git first probes which ssh this is, and that call would be the one dropped.
      await runGit(repo, ["config", "ssh.variant", "simple"]);
      const dropped = join(root, "dropped").replaceAll("\\", "/");
      await runGit(repo, ["config", "core.sshCommand", `ssh_once() { [ -e '${dropped}' ] && eval "$2" && return; : > '${dropped}'; echo "Connection reset by 140.82.121.4 port 22" >&2; return 255; }; ssh_once`]);
      expect(await failure(`git@github.com:${origin}`)).toBe("started");
      expect(fetches()).toBe(2);
    });

    // The first is what git 2.39 printed when a server cut the download; the others end the same way.
    it.each([
      ["error: RPC failed; curl 18 transfer closed with 250520 bytes remaining to read", `${NETWORK}error: RPC failed; curl 18 transfer closed with 250520 bytes remaining to read`, 2],
      ["error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)", `${NETWORK}error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)`, 2],
      ["error: RPC failed; curl 28 Operation too slow. Less than 1000 bytes/sec transferred the last 30 seconds", `${NETWORK}error: RPC failed; curl 28 Operation too slow. Less than 1000 bytes/sec transferred the last 30 seconds`, 1],
    ])("a download that stopped midway: %s", async (line, expected, tries) => {
      const stderr = `${line}\nfetch-pack: unexpected disconnect while reading sideband packet\nfatal: early EOF\n`;
      await withFetch((args) => Promise.reject(new GitCommandError(line, args, 128, stderr)), async () => {
        expect(await failure("https://github.com/packtrain/convoy.git")).toBe(expected);
        expect(fetches()).toBe(tries);
      });
    });

    // Closest is the one above, whose every answer ends in "unexpected disconnect" and so can't show what the first line alone does.
    it.each([
      ["fatal: unable to access 'https://h/timeout.git/': Recv failure: Connection reset by peer", 2],
      ["fatal: unable to access 'https://h/a.git/': Recv failure: Connection was reset", 2],
      ["fatal: unable to access 'https://h/a.git/': OpenSSL SSL_read: Connection was reset, errno 10054", 2],
      ["fatal: unable to access 'https://h/a.git/': OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to h:443", 2],
      ["fatal: unable to access 'https://h/a.git/': OpenSSL SSL_read: error:0A000126:SSL routines::unexpected eof while reading, errno 0", 2],
      ["fatal: unable to access 'https://h/a.git/': GnuTLS recv error (-110): The TLS connection was non-properly terminated.", 2],
      ["fatal: unable to access 'https://h/a.git/': GnuTLS recv error (-54): Error in the pull function.", 2],
      ["fatal: unable to access 'https://h/a.git/': HTTP/2 stream 1 was not closed cleanly: INTERNAL_ERROR (err 2)", 2],
      ["fatal: unable to access 'https://h/a.git/': SSL connection timeout", 1],
    ])("a first request that failed: %s", async (line, tries) => {
      await withFetch((args) => Promise.reject(new GitCommandError(line, args, 128, `${line}\n`)), async () => {
        expect(await failure("https://github.com/packtrain/convoy.git")).toBe(`${NETWORK}${line}`);
        expect(fetches()).toBe(tries);
      });
    });

    it.each([
      ["a broken pipe", ["client_loop: send disconnect: Broken pipe", "fatal: the remote end hung up unexpectedly"], `${NETWORK}client_loop: send disconnect: Broken pipe\n`, 2],
      ["a TCP reset on connect", ["ssh: connect to host h port 22: Connection reset by peer"], `${NETWORK}ssh: connect to host h port 22: Connection reset by peer\n`, 2],
      ["a proxy the host refused", ["channel 0: open failed: connect failed: Connection refused", "Connection closed by UNKNOWN port 65535"], `${NETWORK}channel 0: open failed: connect failed: Connection refused\n`, 1],
      ["a host the proxy couldn't resolve", ["channel 0: open failed: connect failed: Name or service not known", "Connection closed by UNKNOWN port 65535"], `${NETWORK}channel 0: open failed: connect failed: Name or service not known\n`, 1],
      ["a 503 midway", ["error: RPC failed; HTTP 503 curl 22 The requested URL returned error: 503", "fetch-pack: unexpected disconnect while reading sideband packet"], "", 1],
    ])("reads every line of git's answer: %s", async (_, lines, copy, tries) => {
      await withFetch((args) => Promise.reject(new GitCommandError(SSH_FATAL, args, 128, `${[...lines, SSH_FATAL].join("\n")}\n`)), async () => {
        expect(await failure("git@github.com:packtrain/convoy.git")).toBe(`${copy}${SSH_FATAL}`);
        expect(fetches()).toBe(tries);
      });
    });

    it("over SSH, keeps git's line for a cause it doesn't know", async () => {
      await sshPrints("Host key verification failed.");
      expect(await failure("git@github.com:packtrain/convoy.git")).toBe(SSH_FATAL);
    });

    it.each([
      [401, `${SIGN_IN}fatal: could not read Username for '<host>': terminal prompts disabled`],
      [403, `${SIGN_IN}fatal: unable to access '<host>/convoy.git/': The requested URL returned error: 403`],
      [404, `${SIGN_IN}fatal: repository '<host>/convoy.git/' not found`],
      [503, "fatal: unable to access '<host>/convoy.git/': The requested URL returned error: 503"],
    ])("over HTTP, a %i", async (status, expected) => {
      const server = createServer((_, response) => response.writeHead(status, status === 401 ? { "WWW-Authenticate": "Basic" } : {}).end());
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        expect(await failure(`${host}/convoy.git`)).toBe(expected.replace("<host>", host));
      } finally {
        server.close();
      }
    });

    it("over HTTP, a remote nothing answers", async () => {
      const message = await failure("http://127.0.0.1:1/convoy.git");
      expect(message.startsWith(`${NETWORK}fatal: unable to access 'http://127.0.0.1:1/convoy.git/': `)).toBe(true);
    });

    it("points a team environment at its GitHub connection, and only for GitHub", async () => {
      await sshPrints("ERROR: Repository not found.");
      expect(await failure("git@github.com:packtrain/convoy.git", true)).toContain(CONNECTION);
      await runGit(repo, ["remote", "remove", "origin"]);
      expect(await failure("git@gitlab.com:packtrain/convoy.git", true)).toContain(SIGN_IN);
    });

    it("names the limit when the fetch runs past it", async () => {
      const stderr = "fetch-pack: unexpected disconnect while reading sideband packet\n";
      await withFetch((args) => Promise.reject(new GitCommandError("git fetch timed out", args, null, stderr, true)), async () => {
        expect(await failure("git@github.com:packtrain/convoy.git"))
          .toBe("Fetching the base branch timed out\nGit ran past its 2-minute limit. Retry.\ngit fetch timed out");
        expect(fetches()).toBe(1);
      });
    });
  });

  describe("a base branch that is only on origin, or gone from it (OS-3372)", () => {
    const commit = (message: string) => runGit(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", message]);
    const hash = async (ref: string) => (await runGit(repo, ["rev-parse", "--verify", "--quiet", ref], { allowNonZeroExit: true })).stdout.trim();
    const start = (branch: string, baseRef: string, startFromOrigin?: boolean) => createWorktree({ parentPath: repo, branch, baseRef, startFromOrigin });
    let origin: string;
    beforeEach(async () => {
      origin = join(root, "origin.git");
      await runGit(root, ["init", "--bare", "-b", "main", origin]);
      await runGit(repo, ["remote", "add", "origin", origin]);
      await runGit(repo, ["checkout", "-q", "-b", "feat/base"]);
      await commit("base");
      await runGit(repo, ["push", "-q", "origin", "main", "feat/base"]);
      await runGit(repo, ["checkout", "-q", "main"]);
    });
    afterEach(() => vi.unstubAllEnvs());

    it("forgets origin's branch when the remote no longer has it, whatever language git speaks, and keeps the local one", async () => {
      vi.stubEnv("LC_ALL", undefined);
      vi.stubEnv("LANG", "C.UTF-8");
      vi.stubEnv("LANGUAGE", "de");
      await runGit(origin, ["branch", "-D", "feat/base"]);
      await expect(start("feat/new", "feat/base", true)).rejects.toThrow(/^fatal: couldn't find remote ref feat\/base$/);
      expect(await hash("refs/remotes/origin/feat/base")).toBe("");
      expect(await hash("refs/remotes/origin/main")).not.toBe("");
      expect(await hash("refs/heads/feat/base")).not.toBe("");
    });

    // Closest is the one above, whose repository stays where it is.
    it("leaves the repository alone that took the folder's place during the fetch (CR OS-3156 second merge #1)", async () => {
      await runGit(origin, ["branch", "-D", "feat/base"]);
      const other = join(root, "other");
      await runGit(root, ["clone", "-q", repo, other]);
      const base = await hash("refs/remotes/origin/feat/base");
      await runGit(other, ["update-ref", "refs/remotes/origin/feat/base", base]);
      const actual = vi.mocked(runGit).getMockImplementation()!;
      vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
        try { return await actual(cwd, args, options); }
        finally { if (args[0] === "fetch") { await rename(repo, join(root, "moved")); await rename(other, repo); } }
      });
      try { await expect(start("feat/new", "feat/base", true)).rejects.toThrow("couldn't find remote ref"); }
      finally { vi.mocked(runGit).mockImplementation(actual); }
      expect(await hash("refs/remotes/origin/feat/base")).toBe(base);
    });

    it("forgets nothing when the fetch fails for another reason", async () => {
      await runGit(repo, ["remote", "set-url", "origin", join(root, "nowhere.git")]);
      // A cause Convoy doesn't know keeps git's own line (OS-3401).
      await expect(start("feat/new", "feat/base", true)).rejects.toThrow(/^fatal: '.*nowhere\.git' does not appear to be a git repository$/);
      expect(await hash("refs/remotes/origin/feat/base")).not.toBe("");
    });

    it("starts from origin's branch when Start from origin is off and nothing local has the name", async () => {
      const onOrigin = await hash("refs/remotes/origin/feat/base");
      await runGit(repo, ["branch", "-q", "-D", "feat/base"]);
      expect((await start("feat/new", "feat/base")).baseRef).toBe("origin/feat/base");
      expect(await hash("feat/new")).toBe(onOrigin);
    });

    it.each(["branch", "tag"])("prefers a local %s over origin's branch of the same name", async (kind) => {
      await runGit(repo, ["branch", "-q", "-D", "feat/base"]);
      await commit("local");
      await runGit(repo, [kind, "feat/base"]);
      expect((await start("feat/new", "feat/base")).baseRef).toBe("feat/base");
      expect(await hash("feat/new")).toBe(await hash("main"));
    });
  });

  it("attaches an existing branch at the path discovery lists", async () => {
    await runGit(repo, ["branch", "feat/y"]);
    expect(await createWorktree({ parentPath: repo, branch: "feat/y" })).toEqual({ path: await listed("feat/y"), reused: false });
  });

  it("reports a new worktree's path without listing again, so a failed listing can't fail a finished creation", async () => {
    const actual = vi.mocked(runGit).getMockImplementation()!;
    let lists = 0;
    vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
      if (args[0] === "worktree" && args[1] === "list" && ++lists > 1) throw new Error("listing failed");
      return actual(cwd, args, options);
    });
    try {
      const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
      vi.mocked(runGit).mockImplementation(actual);
      expect(created.path).toBe(await listed("feat/x"));
    } finally {
      vi.mocked(runGit).mockImplementation(actual);
    }
  });

  it("finishes a removal Git already did when Windows left the folder open", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    // Windows deletes the files and unregisters the worktree, but keeps a folder another process has open.
    await runGit(repo, ["worktree", "remove", created.path]);
    await mkdir(created.path);
    await removeWorktree({ parentPath: repo, worktreePath: created.path });
    expect((await listWorktrees(repo)).map((wt) => wt.branch)).toEqual(["main"]);
  });

  it("keeps a worktree run's repo label when its multi-repo folder was registered under another spelling", async () => {
    // Closest: checkpoint.test.ts "checkpoints a worktree thread's worktree…", whose folder has one spelling.
    const folder = resolveWorkspacePath(dirname(repo));
    const created = await createWorktree({ parentPath: join(folder, "demo Repo"), branch: "feat/x" });
    // The server links a repo when its path is the folder plus the run's label (relativePathInside).
    expect(created.path).toBe(join(folder, "demo Repo-worktrees", "feat-x"));
    const baseline = await captureRunBaseline(created.path, "thread1", "run1", { folder });
    await writeFile(join(created.path, "edited.txt"), "run\n");
    expect((await captureRunChanges(created.path, baseline!, "thread1", "run1"))?.repos).toEqual([{ path: "demo Repo-worktrees/feat-x" }]);
  });

  it("keeps Git's error for a locked worktree whose folder is gone", async () => {
    // Closest: "finishes a removal Git already did…", whose folder is just as empty but no longer registered.
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    await runGit(repo, ["worktree", "lock", created.path]);
    await rename(created.path, `${created.path}-offline`);
    await expect(removeWorktree({ parentPath: repo, worktreePath: created.path })).rejects.toThrow("locked");
    if (process.platform === "win32") return; // symlinks need Developer Mode on Windows
    // A link to an empty folder at the registered name is not what Windows leaves behind.
    await mkdir(join(root, "empty"));
    await symlink(join(root, "empty"), created.path);
    await expect(removeWorktree({ parentPath: repo, worktreePath: created.path })).rejects.toThrow("locked");
  });

  it("tells apart worktree folders whose names differ by a trailing carriage return", async (context) => {
    // Closest: parseWorktreeList's trailing-space case, which can't show what real Git prints for this name.
    context.skip(process.platform === "win32", "Windows file names can't hold a carriage return");
    await runGit(repo, ["worktree", "add", "-b", "wrong", join(root, "wt")]);
    await runGit(repo, ["worktree", "add", "-b", "intended", join(root, "wt\r")]);
    expect(await listed("intended")).toBe(join(realpathSync.native(root), "wt\r"));
    expect(await listed("wrong")).toBe(join(realpathSync.native(root), "wt"));
  });

  it("refuses a branch whose folder is another branch's worktree", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    await expect(createWorktree({ parentPath: repo, branch: "feat-x" })).rejects.toThrow("already exists on another branch");
    expect(await listed("feat/x")).toBe(created.path);
  });

  it("removes a worktree named in another spelling, never the main checkout or another repository's worktree", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    const other = join(root, "other");
    await runGit(root, ["init", "-b", "main", other]);
    await runGit(other, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const otherWorktree = join(root, "other-feat");
    await runGit(other, ["worktree", "add", "-b", "feat/x", otherWorktree]);

    await expect(removeWorktree({ parentPath: repo, worktreePath: repo })).rejects.toThrow("is a main working tree");
    await expect(removeWorktree({ parentPath: repo, worktreePath: otherWorktree })).rejects.toThrow("is not a working tree");
    await removeWorktree({ parentPath: repo, worktreePath: alias(created.path) });
    expect((await listWorktrees(repo)).map((wt) => wt.branch)).toEqual(["main"]);
    expect((await listWorktrees(other)).map((wt) => wt.branch)).toEqual(["main", "feat/x"]);
  });
});

describe("inspectWorktreeMoveTarget (real git)", () => {
  let repo: string;
  let worktree: string;
  beforeEach(async () => {
    repo = await realpath(await mkdtemp(join(tmpdir(), "convoy-move-test-")));
    worktree = `${repo}-feat`;
    await runGit(repo, ["init", "-b", "main"]);
    await runGit(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    await runGit(repo, ["worktree", "add", "-b", "feat/x", worktree]);
  });
  afterEach(async () => {
    await rm(worktree, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  it("returns the worktree root with the identities the next run verifies", async () => {
    await mkdir(join(worktree, "src"));
    const target = await inspectWorktreeMoveTarget(repo, join(worktree, "src"));
    expect(target).toMatchObject({ path: worktree, branch: "feat/x" });
    const nextRun = await resolveExecutionWorkspace(target.path, { parentPath: repo, ...target });
    expect(nextRun).toEqual({ path: worktree, repositoryId: target.repositoryId, worktreeId: target.worktreeId, branch: "feat/x" });
  });

  it("rejects the main checkout, another repository, and a detached HEAD", async () => {
    await expect(inspectWorktreeMoveTarget(worktree, repo)).rejects.toThrow("not a linked worktree of the thread's repository");
    const other = await mkdtemp(join(tmpdir(), "convoy-move-other-"));
    try {
      await runGit(other, ["init", "-b", "main"]);
      await expect(inspectWorktreeMoveTarget(repo, other)).rejects.toThrow("not a linked worktree of the thread's repository");
    } finally {
      await rm(other, { recursive: true, force: true });
    }
    await runGit(worktree, ["checkout", "--detach"]);
    await expect(inspectWorktreeMoveTarget(repo, worktree)).rejects.toThrow("detached HEAD");
  });
});

// Spec: docs/specs/cli-worktrees.md#automatic-cleanup. Needs an origin, which the recovery tests above don't set up.
describe("worktree cleanup saves and restores changes (real git)", () => {
  const git = (cwd: string, args: string[]) => runGit(cwd, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "protocol.file.allow=always", ...args]);
  const commit = (cwd: string, message: string) => git(cwd, ["commit", "-qam", message]);
  let root: string;
  let repo: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "convoy-cleanup-test-")));
    repo = join(root, "repo");
    await mkdir(repo);
    await runGit(repo, ["init", "-q", "-b", "main"]);
    await writeFile(join(repo, "a.txt"), "one\n");
    await writeFile(join(repo, "b.txt"), "gone\n");
    await runGit(repo, ["add", "."]);
    await commit(repo, "initial");
    await runGit(repo, ["clone", "-q", "--bare", repo, join(root, "origin.git")]);
    await runGit(repo, ["remote", "add", "origin", join(root, "origin.git")]);
    await runGit(repo, ["fetch", "-q", "origin"]);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const save = (path: string, branch: string, maxBytes = 100_000) => saveWorktreeChanges(path, { parentPath: repo, branch, maxBytes });
  const SAVED = { saved: expect.stringMatching(/^[0-9a-f]{40}$/), tree: expect.stringMatching(/^[0-9a-f]{40}$/) };
  const CLEAN = { saved: null, tree: expect.stringMatching(/^[0-9a-f]{40}$/) };
  const savedRef = (branch: string) => runGit(repo, ["rev-parse", "--verify", "--quiet", savedChangesRef(branch)], { allowNonZeroExit: true });
  const remove = (path: string) => removeWorktree({ parentPath: repo, worktreePath: path, force: true });

  it("keeps the branch and its commits, saves edits, deletions and untracked files in a hidden ref, and restores them without origin", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/work", baseRef: "main" });
    await writeFile(join(created.path, "a.txt"), "two\n");
    await commit(created.path, "pushed commit");
    await runGit(created.path, ["push", "-q", "origin", "feat/work"]);
    await writeFile(join(created.path, "a.txt"), "three\n");
    await commit(created.path, "local commit");
    const head = (await runGit(created.path, ["rev-parse", "HEAD"])).stdout.trim();
    await writeFile(join(created.path, "a.txt"), "four\n");
    await rm(join(created.path, "b.txt"));
    await writeFile(join(created.path, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));

    expect(await save(created.path, "feat/work")).toEqual(SAVED);
    await remove(created.path);
    // The PR merged and GitHub deleted the branch: coming back needs no fetch.
    await runGit(repo, ["push", "-q", "origin", "--delete", "feat/work"]);

    const back = await createWorktree({ parentPath: repo, branch: "feat/work", baseRef: "main", startFromOrigin: true });
    expect(back).toMatchObject({ path: created.path, reused: false });
    expect(await restoreSavedChanges(back.path, "feat/work")).toBe("restored");
    expect((await runGit(back.path, ["rev-parse", "HEAD"])).stdout.trim()).toBe(head);
    expect(await readFile(join(back.path, "a.txt"), "utf8")).toBe("four\n");
    expect(existsSync(join(back.path, "b.txt"))).toBe(false);
    expect(await readFile(join(back.path, "latin1.txt"))).toEqual(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    expect((await savedRef("feat/work")).exitCode).not.toBe(0);
    expect(await restoreSavedChanges(back.path, "feat/work")).toBe("none");
  });

  it("a clean worktree saves nothing", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/clean", baseRef: "main" });
    expect(await save(created.path, "feat/clean")).toEqual(CLEAN);
    expect((await savedRef("feat/clean")).exitCode).not.toBe(0);
  });

  // Closest is the test above; it never edits while the save runs.
  it("keeps a worktree that was clean when inspected but changed before its snapshot (CR pre-PR round 1 #2)", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/race", baseRef: "main" });
    const actual = vi.mocked(runGit).getMockImplementation()!;
    vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
      const result = await actual(cwd, args, options);
      if (args[0] === "status") await writeFile(join(created.path, "late.txt"), "written after status\n");
      return result;
    });
    try {
      expect(await save(created.path, "feat/race")).toEqual({ kept: expect.stringContaining("changed") });
    } finally {
      vi.mocked(runGit).mockImplementation(actual);
    }
    expect(await readFile(join(created.path, "late.txt"), "utf8")).toBe("written after status\n");
  });

  it("keeps a worktree whose changes it can't save whole", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/keep", baseRef: "main" });
    const path = created.path;
    // The checkout moved to another branch since the last scan.
    await runGit(path, ["checkout", "-q", "-b", "feat/other"]);
    expect(await save(path, "feat/keep")).toEqual({ kept: expect.stringContaining("branch") });
    await runGit(path, ["checkout", "-q", "feat/keep"]);
    // Staged content that differs from the file on disk lives only in the index.
    await writeFile(join(path, "staged.txt"), "only in the index\n");
    await runGit(path, ["add", "staged.txt"]);
    await rm(join(path, "staged.txt"));
    expect(await save(path, "feat/keep")).toEqual({ kept: expect.stringContaining("staged") });
    await runGit(path, ["reset", "-q"]);
    // A nested repository's files are not in the parent's tree.
    await mkdir(join(path, "nested"));
    await runGit(join(path, "nested"), ["init", "-q"]);
    await writeFile(join(path, "nested", "draft.txt"), "draft\n");
    expect(await save(path, "feat/keep")).toEqual({ kept: expect.stringContaining("nested") });
    await rm(join(path, "nested"), { recursive: true });
    // A save whose removal never happened is reused; one that no longer matches the files is never overwritten.
    await writeFile(join(path, "a.txt"), "first save\n");
    const first = await save(path, "feat/keep");
    expect(first).toEqual(SAVED);
    expect(await save(path, "feat/keep")).toEqual(first);
    await writeFile(join(path, "a.txt"), "second save\n");
    expect(await save(path, "feat/keep")).toEqual({ kept: expect.stringContaining("saved earlier") });
    expect(existsSync(path)).toBe(true);
  });

  it("keeps a worktree with an initialized submodule, changed or not", async () => {
    const sub = join(root, "sub");
    await mkdir(sub);
    await runGit(sub, ["init", "-q", "-b", "main"]);
    await writeFile(join(sub, "s.txt"), "s\n");
    await runGit(sub, ["add", "."]);
    await commit(sub, "sub");
    const created = await createWorktree({ parentPath: repo, branch: "feat/sub", baseRef: "main" });
    await git(created.path, ["submodule", "add", "-q", sub, "sub"]);
    await git(created.path, ["commit", "-qm", "add submodule"]);
    // Its repository lives in the worktree's git folder, so removal would take its unpushed commits (CR pre-PR round 1 #4).
    expect(await save(created.path, "feat/sub")).toEqual({ kept: expect.stringContaining("submodule") });
    await writeFile(join(created.path, "sub", "s.txt"), "edited\n");
    expect(await save(created.path, "feat/sub")).toEqual({ kept: expect.stringContaining("submodule") });
    // Deinit empties the checkout but keeps the repository, with its local commits, in the worktree's git folder (CR pre-PR round 2 #1).
    await git(join(created.path, "sub"), ["checkout", "-q", "--", "s.txt"]);
    await git(join(created.path, "sub"), ["commit", "-q", "--allow-empty", "-m", "unpushed"]);
    await git(join(created.path, "sub"), ["checkout", "-q", "--detach", "HEAD~1"]);
    await git(created.path, ["submodule", "deinit", "-q", "-f", "sub"]);
    expect(existsSync(join(created.path, "sub", ".git"))).toBe(false);
    expect(await save(created.path, "feat/sub")).toEqual({ kept: expect.stringContaining("submodule") });
  });

  // Closest is the test above; there git keeps the repository in modules/, here it lives in the checkout (CR pre-PR round 3 #1).
  it("keeps a worktree with a committed gitlink whose repository is in the checkout", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/embedded", baseRef: "main" });
    const nested = join(created.path, "nested");
    await mkdir(nested);
    await runGit(nested, ["init", "-q", "-b", "main"]);
    await git(nested, ["commit", "-q", "--allow-empty", "-m", "only here"]);
    await git(created.path, ["add", "nested"]);
    await git(created.path, ["commit", "-qm", "embed"]);
    expect(await save(created.path, "feat/embedded")).toEqual({ kept: expect.stringContaining("submodule") });
  });

  it("measures changes before staging them, and reports the size over the cap", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/big", baseRef: "main" });
    await writeFile(join(created.path, "big.txt"), "x".repeat(5000));
    expect(await save(created.path, "feat/big", 1000)).toEqual({ tooLargeBytes: 5000 });
    const objects = await runGit(repo, ["cat-file", "--batch-all-objects", "--batch-check"]);
    expect(objects.stdout).not.toContain(" blob 5000");
  });

  it("restores into a reused worktree only when it is clean at the saved commit, and otherwise keeps the saved ref", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/again", baseRef: "main" });
    await writeFile(join(created.path, "a.txt"), "saved\n");
    expect(await save(created.path, "feat/again")).toEqual(SAVED);
    // Removal never finished: the files are still there, so restoring only drops the ref.
    expect(await restoreSavedChanges(created.path, "feat/again")).toBe("restored");
    expect(await readFile(join(created.path, "a.txt"), "utf8")).toBe("saved\n");

    expect(await save(created.path, "feat/again")).toEqual(SAVED);
    await runGit(created.path, ["checkout", "-q", "--", "a.txt"]);
    await writeFile(join(created.path, "other.txt"), "someone else\n");
    expect(await restoreSavedChanges(created.path, "feat/again")).toEqual({ kept: expect.stringContaining("other changes") });
    await rm(join(created.path, "other.txt"));
    await writeFile(join(created.path, "b.txt"), "moved\n");
    await commit(created.path, "the branch moved");
    expect(await restoreSavedChanges(created.path, "feat/again")).toEqual({ kept: expect.stringContaining("moved") });
    expect((await savedRef("feat/again")).exitCode).toBe(0);
  });

  // Closest is the one above, without a submodule. The user added one to the branch by the time its worktree is back (CR OS-3359 round 4 #1).
  it("restores without touching the edits inside a submodule", async () => {
    const sub = join(root, "sub");
    await runGit(root, ["init", "-q", "-b", "main", sub]);
    await writeFile(join(sub, "s.txt"), "one\n");
    await runGit(sub, ["add", "."]); await commit(sub, "one");
    await git(repo, ["submodule", "add", "-q", sub, "sub"]); await git(repo, ["commit", "-qm", "submodule"]);
    await git(repo, ["config", "submodule.recurse", "true"]);
    const created = await createWorktree({ parentPath: repo, branch: "feat/with-sub", baseRef: "main" });
    await writeFile(join(created.path, "a.txt"), "saved\n");
    expect(await save(created.path, "feat/with-sub")).toEqual(SAVED);
    await runGit(created.path, ["restore", "--no-recurse-submodules", "a.txt"]);
    await git(created.path, ["submodule", "update", "-q", "--init"]);
    await writeFile(join(created.path, "sub/s.txt"), "edited\n");
    expect(await restoreSavedChanges(created.path, "feat/with-sub")).toBe("restored");
    expect([await readFile(join(created.path, "a.txt"), "utf8"), await readFile(join(created.path, "sub/s.txt"), "utf8")]).toEqual(["saved\n", "edited\n"]);
  });

  it("keeps a checkout it can't identify as the planned worktree, or one that is locked", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/who", baseRef: "main" });
    await runGit(repo, ["worktree", "lock", created.path]);
    expect(await save(created.path, "feat/who")).toEqual({ kept: expect.stringContaining("locked") });
    await runGit(repo, ["worktree", "unlock", created.path]);
    // A standalone clone now sits where the worktree was.
    await remove(created.path);
    await runGit(root, ["clone", "-q", "-b", "feat/who", repo, created.path]);
    expect(await save(created.path, "feat/who")).toEqual({ kept: expect.stringContaining("not a worktree") });
  });

  it("saves a staged file that an ignore rule added later would hide, and keeps hidden tracked edits", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/staged", baseRef: "main" });
    await writeFile(join(created.path, "secret.txt"), "staged\n");
    await runGit(created.path, ["add", "secret.txt"]);
    await writeFile(join(created.path, ".gitignore"), "secret.txt\n");
    expect(await save(created.path, "feat/staged")).toEqual(SAVED);
    await remove(created.path);
    const back = await createWorktree({ parentPath: repo, branch: "feat/staged", baseRef: "main" });
    expect(await restoreSavedChanges(back.path, "feat/staged")).toBe("restored");
    expect(await readFile(join(back.path, "secret.txt"), "utf8")).toBe("staged\n");
    // A second cleanup still finds it: restore put it back in the index.
    expect(await save(back.path, "feat/staged")).toEqual(SAVED);
    await remove(back.path);
    const again = await createWorktree({ parentPath: repo, branch: "feat/staged", baseRef: "main" });
    expect(await restoreSavedChanges(again.path, "feat/staged")).toBe("restored");
    expect(await readFile(join(again.path, "secret.txt"), "utf8")).toBe("staged\n");

    const hidden = await createWorktree({ parentPath: repo, branch: "feat/hidden", baseRef: "main" });
    await runGit(hidden.path, ["update-index", "--assume-unchanged", "a.txt"]);
    await writeFile(join(hidden.path, "a.txt"), "local only\n");
    expect(await save(hidden.path, "feat/hidden")).toEqual({ kept: expect.stringContaining("hide") });

    // Restore leaves hidden edits alone as well.
    await runGit(hidden.path, ["update-index", "--no-assume-unchanged", "a.txt"]);
    await writeFile(join(hidden.path, "a.txt"), "saved edit\n");
    expect(await save(hidden.path, "feat/hidden")).toEqual(SAVED);
    await runGit(hidden.path, ["checkout", "--", "a.txt"]);
    await runGit(hidden.path, ["update-index", "--skip-worktree", "a.txt"]);
    await writeFile(join(hidden.path, "a.txt"), "someone's local edit\n");
    expect(await restoreSavedChanges(hidden.path, "feat/hidden")).toEqual({ kept: expect.stringContaining("hide") });
    expect(await readFile(join(hidden.path, "a.txt"), "utf8")).toBe("someone's local edit\n");
    expect((await savedRef("feat/hidden")).exitCode).toBe(0);
  });

  it("counts a deleted file as nothing", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/names", baseRef: "main" });
    await rm(join(created.path, "b.txt"));
    expect(await save(created.path, "feat/names", 1)).toEqual(SAVED);
  });

  // Windows file names are UTF-16, so git never prints one that isn't UTF-8.
  it.skipIf(process.platform === "win32")("keeps a worktree whose file sizes it can't read", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/unreadable", baseRef: "main" });
    // A name that isn't UTF-8 reaches us mangled, so its size can't be read.
    await writeFile(Buffer.concat([Buffer.from(created.path + "/"), Buffer.from([0x67, 0xe9])]), "y".repeat(100));
    expect(await save(created.path, "feat/unreadable", 1000)).toEqual({ kept: expect.stringContaining("size") });
  });

  it("tells whether the checkout still matches what was saved", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/same", baseRef: "main" });
    await writeFile(join(created.path, "a.txt"), "saved\n");
    const saved = await save(created.path, "feat/same");
    if (!("tree" in saved)) throw new Error("not saved");
    expect(await worktreeMatchesSave(created.path, { parentPath: repo, branch: "feat/same" }, saved)).toBe(true);
    await writeFile(join(created.path, "late.txt"), "written after the save\n");
    expect(await worktreeMatchesSave(created.path, { parentPath: repo, branch: "feat/same" }, saved)).toBe(false);
    await rm(join(created.path, "late.txt"));
    // A staged version that differs from the file on disk lives only in the index, which removal deletes.
    await writeFile(join(created.path, "a.txt"), "staged B\n");
    await runGit(created.path, ["add", "a.txt"]);
    await writeFile(join(created.path, "a.txt"), "saved\n");
    expect(await worktreeMatchesSave(created.path, { parentPath: repo, branch: "feat/same" }, saved)).toBe(false);
    expect(await save(created.path, "feat/same")).toEqual({ kept: expect.stringContaining("staged") });
    await runGit(created.path, ["reset", "-q"]);
    await runGit(repo, ["update-ref", "-d", savedChangesRef("feat/same")]);
    // Another run restored the save from this very checkout.
    expect(await worktreeMatchesSave(created.path, { parentPath: repo, branch: "feat/same" }, saved)).toBe(false);
  });

  it("recreates a worktree whose folder vanished while git still listed it, leaving other registrations alone", async () => {
    const moved = await createWorktree({ parentPath: repo, branch: "feat/moved", baseRef: "main" });
    await rename(moved.path, join(root, "moved-by-hand"));
    const created = await createWorktree({ parentPath: repo, branch: "feat/vanished", baseRef: "main" });
    await rm(created.path, { recursive: true, force: true });
    expect(await createWorktree({ parentPath: repo, branch: "feat/vanished", baseRef: "main" })).toMatchObject({ path: created.path, reused: false });
    // A worktree moved by hand (or on an unmounted volume) is still git's to repair.
    expect((await runGit(repo, ["worktree", "list", "--porcelain"])).stdout).toContain(moved.path.replaceAll("\\", "/"));
  });
});

describe("parseWorktreeList", () => {
  // Git for Windows prints `C:/…`; a folder name may end in a space.
  const dev = process.platform === "win32" ? "C:/home/dev" : "/home/dev";
  it("parses main checkout, worktrees, and detached heads into native paths", () => {
    const porcelain = [
      `worktree ${dev}/repo`,
      "HEAD 111",
      "branch refs/heads/main",
      "",
      `worktree ${dev}/repo-worktrees/feat-a `,
      "HEAD 222",
      "branch refs/heads/feat/a",
      "",
      `worktree ${dev}/detached`,
      "HEAD 333",
      "detached",
      "",
    ].join("\n");

    expect(parseWorktreeList(porcelain)).toEqual([
      { path: normalize(`${dev}/repo`), branch: "main", isMain: true },
      { path: normalize(`${dev}/repo-worktrees/feat-a `), branch: "feat/a", isMain: false },
      { path: normalize(`${dev}/detached`), branch: null, isMain: false },
    ]);
  });

  it("returns empty for empty output", () => {
    expect(parseWorktreeList("")).toEqual([]);
  });
});

describe("buildDefaultWorktreePath", () => {
  it("places worktrees in a sibling folder with slash-safe names", () => {
    expect(buildDefaultWorktreePath("/home/dev/repo", "feat/fix-login")).toBe(join("/home/dev/repo-worktrees/feat-fix-login"));
  });
});

describe("dedupeBranchRefs", () => {
  it("collapses origin refs onto local branches and flags remote-only", () => {
    expect(
      dedupeBranchRefs([
        { name: "main", isCurrent: true, isRemote: false },
        { name: "feat/a", isCurrent: false, isRemote: false },
        { name: "origin/main", isCurrent: false, isRemote: true },
        { name: "origin/feat/b", isCurrent: false, isRemote: true },
      ])
    ).toEqual([
      { name: "main", isCurrent: true, remoteOnly: false, onOrigin: true },
      { name: "feat/a", isCurrent: false, remoteOnly: false },
      { name: "feat/b", isCurrent: false, remoteOnly: true },
    ]);
  });

  // A team Space lists only branches origin has, so a local `release` that tracks nothing must still say so (CR OS-2687 round 2 #5).
  it("marks a local branch origin also has, whatever it tracks", () => {
    expect(
      dedupeBranchRefs([
        { name: "release", isCurrent: false, isRemote: false },
        { name: "scratch", isCurrent: false, isRemote: false },
        { name: "origin/release", isCurrent: false, isRemote: true },
      ])
    ).toEqual([
      { name: "release", isCurrent: false, remoteOnly: false, onOrigin: true },
      { name: "scratch", isCurrent: false, remoteOnly: false },
    ]);
  });
});
