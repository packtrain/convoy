import importlib.util
import os
import io
import fcntl
import json
import time
from types import SimpleNamespace
import subprocess
from pathlib import Path
import tempfile
import unittest
import unittest.mock
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("launcher", Path(__file__).with_name("launcher.py"))
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class LauncherPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.identity = "a" * 64
        self.config = {"workspace": str(self.root), "state": str(self.root),
                       "package_root": "/opt/convoy/node_modules/@useconvoy/cli", "installation_root": "/opt/convoy", "control_uid": 1000}
        # The machine running these tests may have systemd; a test that wants a scope says so.
        systemd = patch.object(launcher, "SYSTEMD", self.root / "no-systemd")
        systemd.start()
        self.addCleanup(systemd.stop)

    def cgroup_host(self, controllers="cpu memory pids"):
        """A systemd host's files under the test folder; returns the slice's folder."""
        (self.root / "systemd").mkdir()
        (self.root / "cgroup").mkdir()
        if controllers is not None:
            (self.root / "cgroup" / "cgroup.controllers").write_text(controllers + "\n")
        (self.root / "meminfo").write_text(f"MemTotal: {16 << 20} kB\nMemFree: 1 kB\n")
        for name, path in {"SYSTEMD": "systemd", "CGROUPS": "cgroup", "MEMINFO": "meminfo"}.items():
            patched = patch.object(launcher, name, self.root / path)
            patched.start()
            self.addCleanup(patched.stop)
        return self.root / "cgroup" / "convoy.slice" / "convoy-projects.slice"

    def test_the_memory_cap_leaves_room_for_the_host(self):
        self.cgroup_host()
        gib = launcher.GIB
        for total, expected in [(2, 1.5), (4, 3), (8, 6), (16, 12), (64, 60)]:
            launcher.MEMINFO.write_text(f"MemTotal:       {total << 20} kB\nMemFree: 1 kB\nHugePages_Total: 0\n")
            self.assertEqual(launcher.memory_cap(), expected * gib)

    def test_no_cap_without_systemd_or_cgroup_v2_or_when_it_is_refused(self):
        with patch.object(launcher.subprocess, "run") as run:
            self.assertIsNone(launcher.cap_memory())
            self.cgroup_host(controllers=None)
            self.assertIsNone(launcher.cap_memory())
            (launcher.CGROUPS / "cgroup.controllers").write_text("cpu pids\n")
            self.assertIsNone(launcher.cap_memory())
            run.assert_not_called()
            (launcher.CGROUPS / "cgroup.controllers").write_text("cpu memory pids\n")
            self.assertEqual(launcher.cap_memory(), 12 * launcher.GIB)
            run.side_effect = subprocess.CalledProcessError(1, "systemctl")
            self.assertIsNone(launcher.cap_memory())

    def test_a_scope_refuses_a_uid_that_is_also_an_account_name(self):
        # setpriv reads --reuid=20001 as a name first, so a match would run the sandbox as another account.
        for module, lookup in [(launcher.pwd, "getpwnam"), (launcher.grp, "getgrnam")]:
            with patch.object(module, lookup, side_effect=lambda name: SimpleNamespace(name=name)) as found:
                with self.assertRaisesRegex(ValueError, "administrator intervention"):
                    launcher.project_scope(self.config, 20001)
                found.assert_called_once_with("20001")

    def test_a_project_check_probes_a_scope_without_touching_the_shared_cap(self):
        config, entry = self.config | {"control_uid": os.getuid()}, {"identity": self.identity, "uid": 20001}
        with patch.object(launcher, "write_identity_files"), patch.object(launcher, "sandbox_args", return_value=["bwrap"]), patch.object(launcher, "lease_holder"), \
                patch.object(launcher.os, "chown"), patch.object(launcher.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
            self.assertIsNone(launcher.check(config, entry)["sandbox"])
            self.assertEqual(run.call_args.args[0][0], "bwrap")
            self.cgroup_host()
            run.reset_mock()
            self.assertIsNone(launcher.check(config, entry)["sandbox"])
            args = run.call_args.args[0]
            self.assertEqual(args[0], "/usr/bin/systemd-run")
            self.assertIn("--reuid=65000", args[:args.index("bwrap")])
            self.assertFalse([call for call in run.call_args_list if "set-property" in call.args[0]])
            # The probe runs as 65000, so the project's own UID is looked up too.
            with patch.object(launcher.pwd, "getpwnam", side_effect=lambda name: {"20001": SimpleNamespace(pw_uid=5)}[name]):
                self.assertIn("named 20001", launcher.check(config, entry)["sandbox"])

    def test_a_worker_runs_in_a_capped_scope_and_its_out_of_memory_kill_is_reported(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        config = self.config | {"node": "/usr/bin/node", "cli": "/cli.js"}
        unit = self.cgroup_host() / f"convoy-project-20001-{os.getpid()}.scope"
        unit.mkdir(parents=True)
        for kills, code, stopped, later, expected in [
                (1, 137, False, 0, ["out-of-memory"]), (1, -9, False, 0, ["out-of-memory"]), (0, 137, False, 0, []), (1, 1, False, 0, []), (1, 137, True, 0, []),
                # A tool killed long before the worker ended says nothing about the worker.
                (1, 137, False, 3600, [])]:
            (unit / "memory.events").unlink(missing_ok=True)
            output, polls = io.StringIO(), iter([None])
            stdin, clock = SimpleNamespace(fileno=lambda: 0), iter([100.0])

            def spawn(args, **kwargs):
                os.write(kwargs["pass_fds"][0], b"1")
                child = unittest.mock.MagicMock(returncode=code)
                child.poll.side_effect = lambda: next(polls, code)
                return child

            def select(readers, _writers, changed, _timeout):
                # The scope comes up only now, and the worker is gone by the next poll.
                (unit / "memory.events").write_text(f"low 0\noom 0\noom_kill {kills}\noom_group_kill 7\n")
                return [item for item in readers if item is not stdin or stopped], [], changed
            with patch.object(launcher, "private_directory"), patch.object(launcher, "write_identity_files"), \
                    patch.object(launcher, "runtime_homes"), patch.object(launcher, "sandbox_args", return_value=["bwrap"]), \
                    patch.object(launcher.pwd, "getpwall", return_value=[]), patch.object(launcher.grp, "getgrall", return_value=[]), \
                    patch.object(launcher.signal, "signal"), patch.object(launcher.subprocess, "run") as run, \
                    patch.object(launcher.select, "select", side_effect=select), \
                    patch.object(launcher.time, "monotonic", side_effect=lambda: next(clock, 100.0 + later)), \
                    patch.object(launcher.os, "read", side_effect=lambda fd, size, read=os.read: read(fd, size) if fd else b""), patch.object(launcher.sys, "stdin", stdin), \
                    patch.object(launcher.subprocess, "Popen", side_effect=spawn) as popen, patch.object(launcher.sys, "stdout", output):
                launcher.supervise(config, entry, {"config": {}, "holder": "service"})
            events = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual(events[0]["event"], "drain-ready")
            self.assertEqual([event["reason"] for event in events[1:]], expected)
        self.assertEqual(run.call_args.args[0], ["/usr/bin/systemctl", "set-property", "--runtime", "convoy-projects.slice", f"MemoryMax={12 << 30}"])
        args = popen.call_args.args[0]
        self.assertEqual(args[0], "/usr/bin/systemd-run")
        for option in ["--scope", "--collect", "--slice=convoy-projects.slice", "--property=Delegate=yes", "--property=Before=user@1000.service"]:
            self.assertIn(option, args)
        # systemd-run runs as root, so the UID drop must sit between it and bubblewrap.
        self.assertEqual(args[args.index("--") + 1:args.index("bwrap")], ["/usr/bin/setpriv", "--reuid=20001", "--regid=20001", "--clear-groups", "--inh-caps=-all", "--no-new-privs"])
        mount = args.index("--ro-bind-try")
        self.assertEqual(args[mount + 1:mount + 3], [str(unit / "memory.events"), "/run/convoy-memory.events"])

    def test_managed_credentials_are_bounded_and_cannot_inject_environment(self):
        launcher.validate_credentials({"config": {"codexAuth": {"mode": "managed", "secret": "sentinel"}}})
        for auth in [{"mode": "managed", "secret": "x" * 4097},
                     {"mode": "managed", "secret": "sentinel", "env": {"PATH": "/tmp"}},
                     {"mode": "disabled", "secret": "sentinel"},
                     {"mode": "unexpected"}]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"codexAuth": auth}})

    def test_managed_aws_credentials_need_a_valid_region(self):
        self.assertIn("credentials-aws-v1", launcher.CAPABILITIES)
        for mode in ["mantle", "bedrock"]:
            launcher.validate_credentials({"config": {"codexAuth": {"mode": mode, "secret": "sentinel", "region": "us-gov-west-1"}}})
        for auth in [{"mode": "mantle", "secret": "sentinel"},
                     {"mode": "bedrock", "secret": "sentinel", "region": "us-east-1;id"},
                     {"mode": "mantle", "secret": "sentinel", "region": "us-east-1", "env": {}},
                     {"mode": "managed", "secret": "sentinel", "region": "us-east-1"},
                     {"mode": "bedrock", "secret": "x\n", "region": "us-east-1"}]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"codexAuth": auth}})

    def test_keyless_aws_credentials_carry_an_explicit_iam_marker(self):
        self.assertIn("credentials-iam-v1", launcher.CAPABILITIES)
        for field in ["codexAuth", "claudeAuth"]:
            for mode in ["mantle", "bedrock"]:
                launcher.validate_credentials({"config": {field: {"mode": mode, "region": "us-east-1", "auth": "iam"}}})
            for auth in [{"mode": "bedrock", "region": "us-east-1"},
                         {"mode": "bedrock", "region": "us-east-1", "auth": "sso"},
                         {"mode": "bedrock", "secret": "sentinel", "region": "us-east-1", "auth": "iam"},
                         {"mode": "bedrock", "auth": "iam"},
                         {"mode": "bedrock", "region": "us-east-1;id", "auth": "iam"},
                         {"mode": "bedrock", "region": "us-east-1", "auth": "iam", "env": {}}]:
                with self.assertRaises(ValueError):
                    launcher.validate_credentials({"config": {field: auth}})
        for field, auth in [("claudeAuth", {"mode": "anthropic", "auth": "iam"}),
                            ("codexAuth", {"mode": "managed", "auth": "iam"}),
                            ("claudeAuth", {"mode": "disabled", "auth": "iam"})]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {field: auth}})

    def test_managed_claude_credentials_are_aws_or_disabled(self):
        self.assertIn("credentials-claude-v1", launcher.CAPABILITIES)
        for auth in [{"mode": "mantle", "secret": "sentinel", "region": "us-east-1"}, {"mode": "disabled"}]:
            launcher.validate_credentials({"config": {"claudeAuth": auth, "codexAppServer": False}})
        for auth in [{"mode": "managed", "secret": "sentinel"},
                     {"mode": "native"},
                     {"mode": "bedrock", "secret": "sentinel"},
                     {"mode": "disabled", "env": {}}]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"claudeAuth": auth}})

    def test_extra_claude_keys_are_named_bounded_and_never_disabled(self):
        self.assertIn("credentials-claude-keys-v1", launcher.CAPABILITIES)
        launcher.validate_credentials({"config": {"claudeKeys": {
            "team": {"mode": "mantle", "secret": "sentinel", "region": "us-east-1"},
            "api": {"mode": "anthropic", "secret": "sentinel"},
            "role": {"mode": "bedrock", "region": "us-west-2", "auth": "iam"}}}})
        for keys in [[], {"team": {"mode": "disabled"}}, {"team": {"mode": "managed", "secret": "sentinel"}},
                     {"bad name": {"mode": "anthropic", "secret": "sentinel"}}, {"-team": {"mode": "anthropic", "secret": "sentinel"}},
                     {"team": {"mode": "anthropic", "secret": "sentinel", "env": {}}},
                     {f"k{i}": {"mode": "anthropic", "secret": "sentinel"} for i in range(17)}]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"claudeKeys": keys}})

    def test_managed_anthropic_keys_reach_claude_code_only(self):
        self.assertIn("credentials-anthropic-v1", launcher.CAPABILITIES)
        launcher.validate_credentials({"config": {"claudeAuth": {"mode": "anthropic", "secret": "sentinel"}}})
        for field, auth in [("claudeAuth", {"mode": "anthropic", "secret": "sentinel", "region": "us-east-1"}),
                            ("claudeAuth", {"mode": "anthropic"}),
                            ("claudeAuth", {"mode": "anthropic", "secret": "x\0"}),
                            ("codexAuth", {"mode": "anthropic", "secret": "sentinel"})]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {field: auth}})

    def test_managed_opencode_keys_carry_only_known_slots(self):
        self.assertIn("credentials-opencode-v1", launcher.CAPABILITIES)
        for auth in [{"mode": "managed", "keys": {"openai": "sentinel"}},
                     {"mode": "managed", "keys": {"openai": "sentinel", "anthropic": "other"}}, {"mode": "disabled"}]:
            launcher.validate_credentials({"config": {"opencodeAuth": auth}})
        for auth in [{"mode": "managed", "keys": {}}, {"mode": "managed", "keys": {"cursor": "sentinel"}},
                     {"mode": "managed", "keys": {"openai": "x\n"}}, {"mode": "managed", "keys": ["sentinel"]},
                     {"mode": "managed", "keys": {"openai": "sentinel"}, "secret": "sentinel"},
                     {"mode": "managed", "secret": "sentinel"}, {"mode": "native"}]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"opencodeAuth": auth}})

    def test_managed_opencode_bedrock_key_carries_secret_and_region(self):
        self.assertIn("credentials-opencode-v2", launcher.CAPABILITIES)
        bedrock = {"secret": "sentinel", "region": "eu-west-1"}
        launcher.validate_credentials({"config": {"opencodeAuth": {"mode": "managed", "keys": {"openai": "sentinel", "amazon-bedrock": bedrock}}}})
        for value in ["sentinel", {"secret": "sentinel"}, {**bedrock, "extra": "x"}, {**bedrock, "region": "Moon-1"},
                      {**bedrock, "secret": "x\n"}, ["sentinel", "eu-west-1"]]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"opencodeAuth": {"mode": "managed", "keys": {"amazon-bedrock": value}}}})
        with self.assertRaises(ValueError):
            launcher.validate_credentials({"config": {"opencodeAuth": {"mode": "managed", "keys": {"openai": bedrock}}}})

    def test_managed_cursor_keys_reach_cursor_only(self):
        self.assertIn("credentials-cursor-v1", launcher.CAPABILITIES)
        for auth in [{"mode": "managed", "secret": "sentinel"}, {"mode": "disabled"}]:
            launcher.validate_credentials({"config": {"cursorAuth": auth}})
        for field, auth in [("cursorAuth", {"mode": "managed"}),
                            ("cursorAuth", {"mode": "native"}),
                            ("cursorAuth", {"mode": "anthropic", "secret": "sentinel"}),
                            ("cursorAuth", {"mode": "managed", "secret": "sentinel", "env": {}}),
                            ("cursorAuth", {"mode": "managed", "secret": "x\n"})]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {field: auth}})

    def test_managed_gemini_keys_reach_antigravity_only(self):
        self.assertIn("credentials-antigravity-v1", launcher.CAPABILITIES)
        for auth in [{"mode": "managed", "secret": "sentinel"}, {"mode": "disabled"}]:
            launcher.validate_credentials({"config": {"antigravityAuth": auth}})
        for auth in [{"mode": "managed"}, {"mode": "native"}, {"mode": "anthropic", "secret": "sentinel"},
                     {"mode": "managed", "secret": "sentinel", "env": {}}, {"mode": "managed", "secret": "x\n"}]:
            with self.assertRaises(ValueError):
                launcher.validate_credentials({"config": {"antigravityAuth": auth}})

    def tearDown(self):
        self.temp.cleanup()

    def test_connect_waiting_for_registry_lock_exits_on_owner_eof(self):
        lock = os.open(self.root / "registry.lock", os.O_CREAT | os.O_RDWR, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        source = str(Path(__file__).with_name("launcher.py"))
        script = (
            "import importlib.util,sys;"
            f"s=importlib.util.spec_from_file_location('launcher',{source!r});"
            "m=importlib.util.module_from_spec(s);s.loader.exec_module(m);"
            f"m.load_config=lambda:{{'state':{str(self.root)!r}}};"
            "sys.exit(m.main())"
        )
        child = subprocess.Popen(["python3", "-c", script], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            child.stdin.write((json.dumps({"action": "connect", "identity": self.identity}) + "\n").encode())
            child.stdin.flush()
            time.sleep(0.15)
            child.stdin.close()
            try:
                code = child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                self.fail("Launcher remained blocked on registry.lock after owner EOF")
            self.assertEqual(code, 0, child.stderr.read().decode())
        finally:
            if child.poll() is None:
                child.kill()
            child.wait()
            child.stdout.close()
            child.stderr.close()
            os.close(lock)

    def test_fonts_and_alternatives_are_read_only_and_no_display_socket_is_shared(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        with patch.object(launcher.Path, "exists", return_value=True):
            args = launcher.sandbox_args(self.config, entry)
        # Debian's awk, which and vi are links through /etc/alternatives.
        for item in ["/etc/fonts", "/etc/alternatives"]:
            index = args.index(item)
            self.assertEqual(args[index - 1:index + 2], ["--ro-bind", item, item])
        self.assertNotIn("/tmp/.X11-unix", args)

    def test_failed_reuse_is_audited_again_without_flag(self):
        target = self.root / "a"
        target.mkdir()
        (target / "original").write_text("private")
        os.link(target / "original", target / "alias")
        request = {"identity": self.identity, "path": str(target), "reuse": True}
        registry = {}
        with patch.object(launcher, "allocate_uid", return_value=os.getuid()), \
                patch.object(launcher, "private_directory"), patch.object(launcher, "write_identity_files"), \
                patch.object(launcher, "run_bounded"):
            with self.assertRaisesRegex(ValueError, "hard-linked"):
                launcher.add(self.config, registry, request)
            with self.assertRaisesRegex(ValueError, "hard-linked"):
                launcher.add(self.config, launcher.read_registry(self.config), {**request, "reuse": False})

    def fake_sandbox(self, clone_fails=False, cleanup_works=True):
        """run_bounded as the project UID: git writes into the target; find empties the bound folders."""
        def run(config, entry, command, **kwargs):
            if command[0] == "/usr/bin/git":
                (Path(entry["path"]) / "partial").write_text("half a clone")
                if clone_fails:
                    raise ValueError("git failed")
            if command[0] == "/usr/bin/find" and cleanup_works:
                for folder in [self.root / entry["identity"], Path(entry["path"]), Path(entry["path"] + "-worktrees")]:
                    for item in folder.iterdir():
                        item.unlink()
        return run

    def folders(self, target):
        return [target, Path(str(target) + "-worktrees"), self.root / self.identity,
                self.root / (self.identity + ".passwd"), self.root / (self.identity + ".group")]

    def test_failed_clone_leaves_nothing_so_a_retry_can_change_the_source(self):
        target = self.root / "a"
        request = {"identity": self.identity, "path": str(target), "clone": "https://example.com/wrong.git"}
        with patch.object(launcher, "private_directory", side_effect=lambda p, *a, **k: Path(p).mkdir(exist_ok=True)), \
                patch.object(launcher, "write_identity_files"), patch.object(launcher, "run_bounded", side_effect=self.fake_sandbox(clone_fails=True)) as run:
            with self.assertRaisesRegex(ValueError, "git clone failed for https://example.com/wrong.git. Check the URL"):
                launcher.add(self.config, {}, request)
            # Root deletes nothing itself: the project's UID empties its folders, root removes them once empty.
            self.assertEqual(run.call_args.args[2][0], "/usr/bin/find")
            self.assertEqual(launcher.read_registry(self.config), {})
            for path in self.folders(target):
                self.assertFalse(path.exists(), path)
            run.side_effect = self.fake_sandbox()
            launcher.add(self.config, launcher.read_registry(self.config), {**request, "clone": "https://example.com/right.git"})
            self.assertIn("https://example.com/right.git", [call.args[2] for call in run.call_args_list][-1])

    def test_a_cleanup_that_leaves_files_keeps_the_uid_reserved_until_a_retry_finishes_it(self):
        target = self.root / "a"
        request = {"identity": self.identity, "path": str(target), "clone": "https://example.com/repo.git"}
        with patch.object(launcher, "private_directory", side_effect=lambda p, *a, **k: Path(p).mkdir(exist_ok=True)), \
                patch.object(launcher, "write_identity_files"), patch.object(launcher, "run_bounded", side_effect=self.fake_sandbox(clone_fails=True, cleanup_works=False)) as run:
            with self.assertRaisesRegex(ValueError, "git clone failed"):
                launcher.add(self.config, {}, request)
            kept = launcher.read_registry(self.config)
            self.assertEqual(kept[self.identity]["uid"], 20000)
            self.assertTrue((target / "partial").exists())
            run.side_effect = self.fake_sandbox()
            entry = launcher.add(self.config, kept, request)
        self.assertTrue(entry["ready"])

    def test_a_pending_clone_left_by_a_dead_launcher_restarts_with_the_requests_source(self):
        target = self.root / "a"
        for source in ["https://example.com/old.git", "https://example.com/new.git", None]:
            with self.subTest(source=source):
                for folder in [target, Path(str(target) + "-worktrees"), self.root / self.identity]:
                    folder.mkdir(exist_ok=True)
                (target / "partial").write_text("left by a launcher that died mid-clone")
                registry = {self.identity: {"identity": self.identity, "uid": 20001, "path": str(target), "ready": False,
                                            "enabled": False, "clone": "https://example.com/old.git", "reuse": False}}
                launcher.save_registry(self.config, registry)
                with patch.object(launcher, "private_directory", side_effect=lambda p, *a, **k: Path(p).mkdir(exist_ok=True)), \
                        patch.object(launcher, "write_identity_files"), patch.object(launcher, "run_bounded", side_effect=self.fake_sandbox()) as run:
                    entry = launcher.add(self.config, registry, {"identity": self.identity, "path": str(target), **({"clone": source} if source else {})})
                self.assertEqual(entry["clone"], source)
                self.assertEqual([call.args[2][0] for call in run.call_args_list], ["/usr/bin/find", "/bin/true"] + (["/usr/bin/git"] if source else []))
                self.assertEqual([item.name for item in target.iterdir()], ["partial"] if source else [])
                launcher.save_registry(self.config, {})
                for folder in [target, Path(str(target) + "-worktrees"), self.root / self.identity]:
                    for item in folder.iterdir():
                        item.unlink()

    def test_cleanup_never_touches_a_folder_that_is_not_the_projects(self):
        # A folder the project does not own, as after the control account renamed another project's onto this path.
        target = self.root / "a"
        target.mkdir(mode=0o755)
        (target / "sentinel").write_text("someone else's")
        registry = {self.identity: {"identity": self.identity, "uid": 20001, "path": str(target), "ready": False,
                                    "enabled": False, "clone": "https://example.com/repo.git", "reuse": False}}
        launcher.save_registry(self.config, registry)
        with patch.object(launcher, "run_bounded") as run:
            with self.assertRaisesRegex(ValueError, "must already be owned"):
                launcher.add(self.config, registry, {"identity": self.identity, "path": str(target), "clone": "https://example.com/repo.git"})
        run.assert_not_called()
        self.assertTrue((target / "sentinel").exists())
        self.assertIn(self.identity, launcher.read_registry(self.config))

    def test_refusals_the_web_setup_rewords_keep_their_wording(self):
        # apps/cli/src/commands/service/enrollments.ts `popupError` matches these prefixes.
        (self.root / "taken").mkdir()
        (self.root / "free-worktrees").mkdir()
        other = {"identity": "b" * 64, "uid": 20002, "path": str(self.root / "used"), "ready": True}
        ready = {"identity": self.identity, "uid": 20001, "path": str(self.root / "mine"), "ready": True, "clone": "https://example.com/a.git"}
        for registry, path, extra, refusal in [
            ({}, "taken", {}, "^Folder exists"),
            ({"b" * 64: other}, "used", {}, "^Workspace or worktree path already reserved"),
            ({}, "free", {}, "^Worktree directory already exists"),
            ({self.identity: ready}, "elsewhere", {}, "^This project already has a different workspace"),
            ({self.identity: ready}, "mine", {"clone": "https://example.com/b.git"}, "^Project already exists with a different clone source"),
        ]:
            with self.subTest(refusal=refusal), self.assertRaisesRegex(ValueError, refusal):
                launcher.add(self.config, registry, {"identity": self.identity, "path": str(self.root / path), **extra})

    def test_clone_token_reaches_only_the_clone_and_is_never_saved(self):
        target = self.root / "a"
        # GitHub's stateless installation tokens are ghs_APPID_JWT: long, with dots and hyphens.
        token = "ghs_12345_" + "eyJhbGciOiJSUzI1NiJ9." + "a-b_c" * 100 + ".sig-nat_ure"
        request = {"identity": self.identity, "path": str(target), "clone": "https://github.com/acme/app.git", "token": token}
        with patch.object(launcher, "private_directory", side_effect=lambda p, *a, **k: Path(p).mkdir(exist_ok=True)), \
                patch.object(launcher, "write_identity_files"), patch.object(launcher, "run_bounded") as run:
            entry = launcher.add(self.config, {}, request)
        self.assertEqual([call.kwargs.get("credentials") for call in run.call_args_list], [None, ("github.com", token)])
        self.assertNotIn(token, json.dumps(entry) + Path(self.root / "registry.json").read_text())
        for bad in ["", "x" * 5000, "ghs_a\nb", "ghs_a b", 5]:
            with self.assertRaisesRegex(ValueError, "Invalid clone token"):
                launcher.add(self.config, {}, {**request, "token": bad})
        with self.assertRaisesRegex(ValueError, "Invalid clone token"):
            launcher.add(self.config, {}, {"identity": self.identity, "path": str(target), "token": token})

    def test_a_team_setup_clones_one_repository_at_the_root_and_several_into_subfolders(self):
        # OS-2687, clone-repositories-v1: each clone gets its own repository's token.
        target = self.root / "a"
        one = [{"url": "https://github.com/acme/app.git", "folder": ".", "token": "ghs_one"}]
        two = [{"url": "https://github.com/acme/app.git", "folder": "app", "token": "ghs_app"},
               {"url": "https://github.com/acme/api.git", "folder": "api", "token": "ghs_api"}]
        for repositories, targets in [(one, [str(target)]), (two, [str(target / "app"), str(target / "api")])]:
            with self.subTest(count=len(repositories)), \
                    patch.object(launcher, "private_directory", side_effect=lambda p, *a, **k: Path(p).mkdir(exist_ok=True)), \
                    patch.object(launcher, "write_identity_files"), patch.object(launcher, "run_bounded") as run:
                entry = launcher.add(self.config, {}, {"identity": self.identity, "path": str(target), "repositories": repositories})
                clones = [call for call in run.call_args_list if call.args[2][0] == "/usr/bin/git"]
                self.assertEqual([call.args[2][-2:] for call in clones], [[item["url"], path] for item, path in zip(repositories, targets)])
                self.assertEqual([call.kwargs["credentials"] for call in clones], [("github.com", item["token"]) for item in repositories])
                self.assertTrue(entry["ready"])
                self.assertNotIn("ghs_", Path(self.root / "registry.json").read_text())
                # Set up again (an admin removed the Space): the clones it has stay, whatever is linked now.
                again = launcher.add(self.config, launcher.read_registry(self.config), {"identity": self.identity, "path": str(target), "repositories": one})
                self.assertTrue(again["ready"])
                launcher.save_registry(self.config, {})
                target.rmdir()
                Path(str(target) + "-worktrees").rmdir()
                (self.root / self.identity).rmdir()
        # Clones that would outlast the tokens' hour stop before the next one starts, and nothing is kept.
        clock = iter([0, 0, launcher.CLONE_TOKEN_SECONDS])
        with patch.object(launcher.time, "monotonic", side_effect=lambda: next(clock)), \
                patch.object(launcher, "private_directory", side_effect=lambda p, *a, **k: Path(p).mkdir(exist_ok=True)), \
                patch.object(launcher, "write_identity_files"), patch.object(launcher, "run_bounded", side_effect=self.fake_sandbox()) as run:
            with self.assertRaisesRegex(ValueError, "longer than 50 minutes"):
                launcher.add(self.config, {}, {"identity": self.identity, "path": str(target), "repositories": two})
        self.assertEqual([call.args[2][0] for call in run.call_args_list].count("/usr/bin/git"), 1)
        self.assertEqual(launcher.read_registry(self.config), {})
        for bad in [[], [5], [{**one[0], "folder": "app"}], [{**two[0], "folder": "."}, two[1]], [two[0], {**two[1], "folder": "app"}],
                    [two[0], {**two[1], "folder": "../x"}], [two[0], {**two[1], "folder": ".hidden"}], [{**one[0], "token": "a b"}],
                    [{**one[0], "url": "https://x:y@github.com/acme/app.git"}], [{**one[0], "extra": 1}]]:
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "Invalid repositories"):
                launcher.add(self.config, {}, {"identity": self.identity, "path": str(target), "repositories": bad})

    def test_clone_token_is_read_from_a_file_and_offered_only_to_the_clones_host(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        seen = {}

        def run(args, **kwargs):
            index = args.index("--ro-bind-data")
            seen["token"] = os.read(int(args[index + 1]), 100).decode()
            seen["args"] = args
            return SimpleNamespace(returncode=0, stderr=b"")
        with patch.object(launcher.subprocess, "run", side_effect=run):
            launcher.run_bounded(self.config, entry, ["/usr/bin/git", "clone", "--", "https://github.com/acme/app.git", "/x"],
                                 credentials=("github.com", "ghs_secret123"))
        self.assertEqual(seen["token"], "ghs_secret123")
        self.assertNotIn("ghs_secret123", " ".join(seen["args"]))
        setting = lambda name: seen["args"][seen["args"].index(name) + 1]
        self.assertEqual(setting("GIT_CONFIG_KEY_1"), "credential.https://github.com.helper")
        self.assertEqual(setting("GIT_TERMINAL_PROMPT"), "0")

    def test_remove_revokes_execution_and_readd_restores_it(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a"), "ready": True}
        launcher.save_registry(self.config, {self.identity: entry})
        request = {"action": "remove", "identity": self.identity}
        with patch.object(launcher, "load_config", return_value=self.config), \
                patch.object(launcher.sys, "argv", ["launcher"]), \
                patch.object(launcher.sys, "stdin", SimpleNamespace(buffer=io.BytesIO(launcher.json.dumps(request).encode()))), \
                patch("builtins.print"):
            launcher.main()
        with patch.object(launcher, "load_config", return_value=self.config), \
                patch.object(launcher.sys, "argv", ["launcher", "shell", self.identity]), \
                patch.object(launcher, "supervise") as supervise:
            with self.assertRaisesRegex(ValueError, "registered|disabled"):
                launcher.main()
            supervise.assert_not_called()
        with patch.object(launcher, "private_directory"):
            restored = launcher.add(self.config, launcher.read_registry(self.config), request | {"path": entry["path"]})
        self.assertTrue(restored["enabled"])
        self.assertEqual(restored["uid"], entry["uid"])

    def test_worker_pipe_stays_open_until_stop_without_terminating_bwrap(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        config = self.config | {"node": "/usr/bin/node", "cli": "/cli.js"}
        pipe = io.BytesIO()
        observed = []
        with patch.object(launcher, "private_directory"), patch.object(launcher, "write_identity_files"), \
                patch.object(launcher, "runtime_homes"), \
                patch.object(launcher.pwd, "getpwall", return_value=[]), patch.object(launcher.grp, "getgrall", return_value=[]), \
                patch.object(launcher.signal, "signal"), patch.object(launcher.os, "read", return_value=b""), \
                patch.object(launcher.select, "select", side_effect=lambda read, *_: (read, [], [])), \
                patch.object(launcher.subprocess, "Popen") as spawn:
            child = spawn.return_value
            child.stdin = pipe
            commands = iter([b"D", b""])
            launcher.os.read.side_effect = lambda fd, _: next(commands) if fd == launcher.sys.stdin.fileno() else b"1"
            statuses = iter([None, None, 0, 0])
            def poll():
                if len(observed) == 1:
                    self.assertTrue(pipe.getvalue().endswith(b"D"))
                observed.append(pipe.closed)
                return next(statuses)
            child.poll.side_effect = poll
            child.returncode = 0
            launcher.supervise(config, entry, {"config": {}})
            self.assertGreaterEqual(len(observed), 3)
            self.assertFalse(observed[0])
            self.assertTrue(pipe.closed)
            child.terminate.assert_not_called()
            self.assertTrue(spawn.call_args.kwargs.get("start_new_session"))

    def test_runtimes_are_detected_at_launch_from_trusted_binaries(self):
        binaries = {"codex": "/usr/local/bin/codex", "claude": "/home/x/claude"}

        def trusted(path, owners=(0,)):
            if str(path).startswith("/home/"):
                raise ValueError("untrusted")
            return Path(path)
        with patch.object(launcher.shutil, "which", side_effect=lambda name, path=None: binaries.get(name)), \
                patch.object(launcher.Path, "resolve", lambda self, strict=False: self), \
                patch.object(launcher, "trusted_path", side_effect=trusted):
            self.assertEqual(launcher.detect_runtimes(self.config), ["codex"])
            args = launcher.sandbox_args(self.config | {"verified_runtimes": ["claude-code"]}, {"identity": self.identity, "path": str(self.root / "a")})
        self.assertEqual(args[args.index("CONVOY_PROJECT_RUNTIMES") + 1], "codex")

    def test_skipped_runtimes_and_missing_logins_reach_the_worker(self):
        binaries = {"codex": "/usr/local/bin/codex", "claude": "/opt/claude"}
        home = self.root / self.identity
        (home / ".codex").mkdir(parents=True)

        def trusted(path, owners=(0,)):
            if str(path) == "/opt/claude":
                raise ValueError("untrusted")
            return Path(path)
        with patch.object(launcher.shutil, "which", side_effect=lambda name, path=None: binaries.get(name)), \
                patch.object(launcher.Path, "resolve", lambda self, strict=False: self), \
                patch.object(launcher, "trusted_path", side_effect=trusted):
            self.assertEqual(launcher.runtime_states(self.config), {"codex": "ready", "claude-code": "untrusted", "cursor": "missing", "opencode": "missing", "antigravity": "missing"})
            args = launcher.sandbox_args(self.config, {"identity": self.identity, "path": str(self.root / "a")})
            self.assertEqual(args[args.index("CONVOY_PROJECT_UNTRUSTED") + 1], "claude-code")
            self.assertEqual(args[args.index("CONVOY_PROJECT_LOGGED_OUT") + 1], "codex")
            (home / ".codex" / "auth.json").write_text("{}")
            args = launcher.sandbox_args(self.config, {"identity": self.identity, "path": str(self.root / "a")})
            self.assertEqual(args[args.index("CONVOY_PROJECT_LOGGED_OUT") + 1], "")
            # The login runs outside the runner, so the sandbox keeps agy from replacing itself.
            self.assertEqual(args[args.index("AGY_CLI_DISABLE_AUTO_UPDATE") + 1], "1")

    def test_login_files_are_found_without_following_project_links(self):
        home, outside = self.root / "home", self.root / "outside"
        (home / ".claude").mkdir(parents=True)
        outside.mkdir()
        (outside / ".credentials.json").write_text("{}")
        (home / ".codex").symlink_to(outside)
        (home / ".claude" / ".credentials.json").symlink_to(outside / ".credentials.json")
        (home / ".config").symlink_to(outside)
        (outside / "cursor").mkdir()
        (outside / "cursor" / "auth.json").write_text("{}")
        (home / ".gemini").symlink_to(outside)
        (outside / "antigravity-cli").mkdir()
        (outside / "antigravity-cli" / "antigravity-oauth-token").write_text("{}")
        self.assertEqual(launcher.runtime_files(home), {"codex": (False, False), "claude-code": (True, False), "cursor": (False, False), "opencode": (False, False), "antigravity": (False, False)})
        (home / ".claude" / ".credentials.json").unlink()
        (home / ".claude" / ".credentials.json").write_text("{}")
        self.assertEqual(launcher.runtime_files(home)["claude-code"], (True, True))
        (home / ".config").unlink()
        (home / ".config" / "cursor").mkdir(parents=True)
        self.assertEqual(launcher.runtime_files(home)["cursor"], (True, False))
        (home / ".config" / "cursor" / "auth.json").write_text("{}")
        self.assertEqual(launcher.runtime_files(home)["cursor"], (True, True))
        (home / ".local" / "share" / "opencode").mkdir(parents=True)
        (home / ".local" / "share" / "opencode" / "auth.json").write_text("{}")
        self.assertEqual(launcher.runtime_files(home)["opencode"], (True, True))
        (home / ".gemini").unlink()
        (home / ".gemini" / "antigravity-cli").mkdir(parents=True)
        self.assertEqual(launcher.runtime_files(home)["antigravity"], (True, False))
        (home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token").write_text("{}")
        self.assertEqual(launcher.runtime_files(home)["antigravity"], (True, True))
        self.assertEqual(launcher.runtime_files(self.root / "absent"), {"codex": (False, False), "claude-code": (False, False), "cursor": (False, False), "opencode": (False, False), "antigravity": (False, False)})

    def test_a_held_lease_names_its_holder(self):
        fd = launcher.take_lease(self.config, self.identity, "shell")
        try:
            with self.assertRaisesRegex(ValueError, "in use by a private project shell") as raised:
                launcher.take_lease(self.config, self.identity, "service")
            self.assertEqual(raised.exception.holder, "shell")
            self.assertEqual(launcher.lease_holder(self.config, self.identity), "shell")
        finally:
            os.close(fd)
        self.assertIsNone(launcher.lease_holder(self.config, self.identity))
        (self.root / (self.identity + ".lease")).write_text("anything")
        fd = launcher.lock_file(self.config, self.identity + ".lease", True)
        try:
            self.assertEqual(launcher.lease_holder(self.config, self.identity), "unknown")
        finally:
            os.close(fd)

    def test_service_connect_reports_a_held_lease_as_an_event(self):
        launcher.save_registry(self.config, {self.identity: {"identity": self.identity, "uid": 20001, "path": str(self.root / "a"), "ready": True}})
        fd = launcher.take_lease(self.config, self.identity, "login")
        read, write = os.pipe()
        os.write(write, (json.dumps({"action": "connect", "identity": self.identity, "holder": "service", "config": {}}) + "\n").encode())
        output = io.StringIO()
        try:
            with open(read, "r") as stdin, patch.object(launcher, "load_config", return_value=self.config), \
                    patch.object(launcher.sys, "argv", ["launcher"]), patch.object(launcher.sys, "stdin", stdin), \
                    patch.object(launcher.sys, "stdout", output):
                with self.assertRaisesRegex(ValueError, "runtime login"):
                    launcher.main()
        finally:
            os.close(fd)
            os.close(write)
        event = json.loads(output.getvalue())
        self.assertEqual({key: event[key] for key in ["event", "status", "reason", "holder"]},
                         {"event": "status", "status": "failed", "reason": "project-active", "holder": "login"})

    def test_service_worker_reports_a_sandbox_that_never_started(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        config = self.config | {"node": "/usr/bin/node", "cli": "/cli.js"}
        for started, expected in [(False, ["sandbox-failed"]), (True, [])]:
            output = io.StringIO()

            def spawn(args, **kwargs):
                if started:
                    os.write(kwargs["pass_fds"][0], b"1")
                child = unittest.mock.MagicMock()
                child.poll.return_value = 1
                child.returncode = 1
                return child
            with patch.object(launcher, "private_directory"), patch.object(launcher, "write_identity_files"), \
                    patch.object(launcher, "runtime_homes"), patch.object(launcher, "sandbox_args", return_value=[]), \
                    patch.object(launcher.pwd, "getpwall", return_value=[]), patch.object(launcher.grp, "getgrall", return_value=[]), \
                    patch.object(launcher.signal, "signal"), \
                    patch.object(launcher.subprocess, "Popen", side_effect=spawn), patch.object(launcher.sys, "stdout", output):
                self.assertEqual(launcher.supervise(config, entry, {"config": {}, "holder": "service"}), 1)
            events = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual(events[0]["event"], "drain-ready")
            self.assertEqual([event["reason"] for event in events[1:]], expected)

    def test_check_reports_each_precondition_without_changing_the_project(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        home = self.root / self.identity
        (home / ".codex").mkdir(parents=True)
        (home / ".codex" / "auth.json").write_text("{}")
        fd = launcher.take_lease(self.config, self.identity, "service")
        try:
            with patch.object(launcher, "check_boundary", side_effect=ValueError("Sandbox check failed: bwrap: denied.")), \
                    patch.object(launcher, "runtime_states", return_value={"codex": "ready", "claude-code": "missing", "cursor": "missing", "opencode": "missing", "antigravity": "missing"}):
                result = launcher.check(self.config, entry)
        finally:
            os.close(fd)
        self.assertEqual(result, {"sandbox": "Sandbox check failed: bwrap: denied.", "holder": "service", "runtimes": {
            "codex": {"state": "ready", "home": True, "loggedIn": True},
            "claude-code": {"state": "missing", "home": False, "loggedIn": False},
            "cursor": {"state": "missing", "home": False, "loggedIn": False},
            "opencode": {"state": "missing", "home": False, "loggedIn": False},
            "antigravity": {"state": "missing", "home": False, "loggedIn": False}}})
        self.assertFalse((home / ".claude").exists())

    def test_runtime_homes_are_created_without_following_symlinks(self):
        home, outside = self.root / "home", self.root / "outside"
        home.mkdir()
        outside.mkdir(mode=0o755)
        (home / ".claude").symlink_to(outside)
        launcher.runtime_homes(home, os.getuid())
        self.assertEqual((home / ".codex").stat().st_mode & 0o777, 0o700)
        self.assertTrue((home / ".claude").is_symlink())
        self.assertEqual(outside.stat().st_mode & 0o777, 0o755)
        self.assertEqual((home / ".config" / "cursor").stat().st_mode & 0o777, 0o700)
        self.assertEqual((home / ".local" / "share" / "opencode").stat().st_mode & 0o777, 0o700)
        self.assertEqual((home / ".gemini" / "antigravity-cli").stat().st_mode & 0o777, 0o700)
        linked = self.root / "linked"
        linked.mkdir()
        (linked / ".config").symlink_to(outside)
        launcher.runtime_homes(linked, os.getuid())
        self.assertFalse((outside / "cursor").exists())

    def test_login_runs_only_the_detected_runtime_login(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        with patch.object(launcher, "private_directory"), patch.object(launcher, "write_identity_files"), \
                patch.object(launcher, "runtime_homes"), patch.object(launcher, "sandbox_args", return_value=[]), \
                patch.object(launcher.pwd, "getpwall", return_value=[]), patch.object(launcher.grp, "getgrall", return_value=[]), \
                patch.object(launcher.signal, "signal"), patch.object(launcher.subprocess, "Popen") as spawn:
            spawn.return_value.poll.return_value = 0
            spawn.return_value.returncode = 0
            with patch.object(launcher, "detect_runtimes", return_value=["codex"]):
                launcher.supervise(self.config, entry, {"login": "codex"}, shell=True)
                self.assertIn("codex login --device-auth", spawn.call_args.args[0])
                with self.assertRaisesRegex(ValueError, "Claude Code is not installed system-wide"):
                    launcher.supervise(self.config, entry, {"login": "claude-code"}, shell=True)
            with patch.object(launcher, "detect_runtimes", return_value=["cursor"]):
                launcher.supervise(self.config, entry, {"login": "cursor"}, shell=True)
                self.assertIn("NO_OPEN_BROWSER=1 cursor-agent login", spawn.call_args.args[0])
            with patch.object(launcher, "detect_runtimes", return_value=["opencode"]):
                launcher.supervise(self.config, entry, {"login": "opencode"}, shell=True)
                self.assertIn("opencode auth login", spawn.call_args.args[0])
            with patch.object(launcher, "detect_runtimes", return_value=["antigravity"]):
                launcher.supervise(self.config, entry, {"login": "antigravity"}, shell=True)
                self.assertIn("agy acp --login", spawn.call_args.args[0])

    def test_boundary_check_explains_a_user_namespace_denial(self):
        failed = subprocess.CompletedProcess([], 1, "", "bwrap: setting up uid map: Permission denied\n")
        with patch.object(launcher, "write_identity_files"), patch.object(launcher, "sandbox_args", return_value=[]), \
                patch.object(launcher.os, "chown"), patch.object(launcher.subprocess, "run", return_value=failed):
            with self.assertRaisesRegex(ValueError, "uid map: Permission denied.*AppArmor"):
                launcher.check_boundary(self.config | {"control_uid": os.getuid()})

    def test_boundary_check_keeps_the_apparmor_hint_off_other_bwrap_errors(self):
        failed = subprocess.CompletedProcess([], 1, "", "bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)\n")
        with patch.object(launcher, "write_identity_files"), patch.object(launcher, "sandbox_args", return_value=[]), \
                patch.object(launcher.os, "chown"), patch.object(launcher.subprocess, "run", return_value=failed):
            with self.assertRaises(ValueError) as raised:
                launcher.check_boundary(self.config | {"control_uid": os.getuid()})
        self.assertIn("ENOSPC", str(raised.exception))
        self.assertNotIn("AppArmor", str(raised.exception))

    def test_boundary_check_removes_its_folders_when_setup_fails(self):
        real = launcher.tempfile.mkdtemp
        calls = iter([real, real, OSError("disk full")])

        def mkdtemp(**kwargs):
            step = next(calls)
            if isinstance(step, Exception):
                raise step
            return step(**kwargs)
        with patch.object(launcher.tempfile, "mkdtemp", side_effect=mkdtemp):
            with self.assertRaises(OSError):
                launcher.check_boundary(self.config | {"control_uid": os.getuid()})
        self.assertEqual(list(self.root.iterdir()), [])

    def test_private_shell_has_job_control_in_a_detached_session(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        with patch.object(launcher, "private_directory"), patch.object(launcher, "write_identity_files"), \
                patch.object(launcher, "sandbox_args", return_value=[]), patch.object(launcher, "runtime_homes"), \
                patch.object(launcher.pwd, "getpwall", return_value=[]), \
                patch.object(launcher.grp, "getgrall", return_value=[]), \
                patch.object(launcher.signal, "signal"), patch.object(launcher.subprocess, "Popen") as spawn:
            spawn.return_value.poll.return_value = 0
            spawn.return_value.returncode = 0
            launcher.supervise(self.config, entry, {}, shell=True)
            command = spawn.call_args.args[0]
        result = subprocess.run(command, input="set -o\nexit\n", capture_output=True,
                                text=True, start_new_session=True, env=launcher.SAFE_ENV, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, r"monitor\s+on")
        self.assertNotIn("no job control", result.stdout + result.stderr)

    def test_registry_persists_private_atomic_snapshots(self):
        registry = {self.identity: {"uid": 20001, "path": str(self.root / "a"), "ready": False}}
        launcher.save_registry(self.config, registry)
        file = self.root / "registry.json"
        self.assertEqual(launcher.read_registry(self.config), registry)
        self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        with file.open() as previous:
            registry[self.identity]["ready"] = True
            launcher.save_registry(self.config, registry)
            self.assertFalse(launcher.json.load(previous)[self.identity]["ready"])
        self.assertEqual(launcher.read_registry(self.config), registry)
        self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.root / "registry.tmp").exists())

    def test_paths_reject_traversal_symlinks_and_reserved_worktrees(self):
        (self.root / "link").symlink_to("/tmp")
        for name in ["../escape", "link", "a-worktrees", "a/../b", ".", "nested/child"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                launcher.validate_target(self.config, {}, self.identity, str(self.root) + "/" + name)
        target = str(self.root / "a")
        self.assertEqual(launcher.validate_target(self.config, {}, self.identity, target), Path(target))
        registry = {"b" * 64: {"path": target, "uid": 20000}}
        with self.assertRaises(ValueError):
            launcher.validate_target(self.config, registry, self.identity, target)

    def test_same_project_keeps_uid_and_path(self):
        registry = {self.identity: {"uid": 20001, "path": str(self.root / "a")}}
        self.assertEqual(launcher.allocate_uid(registry, self.identity), 20001)
        with self.assertRaises(ValueError):
            launcher.validate_target(self.config, registry, self.identity, str(self.root / "b"))

    def test_retained_uid_collision_fails_before_preparation(self):
        registry = {self.identity: {"uid": 20001, "path": str(self.root / "a")}}
        account = type("Account", (), {"pw_uid": 20001})()
        with patch.object(launcher.pwd, "getpwall", return_value=[account]):
            with self.assertRaisesRegex(ValueError, "system account"):
                launcher.allocate_uid(registry, self.identity)
            # A pending clone's cleanup would run as that account, so add refuses before it (OS-2675 CR round 2 #1).
            pending = {self.identity: {"identity": self.identity, "uid": 20001, "path": str(self.root / "a"), "ready": False,
                                       "clone": "https://example.com/repo.git"}}
            with patch.object(launcher, "run_bounded") as run, patch.object(launcher, "private_directory") as owned:
                with self.assertRaisesRegex(ValueError, "system account"):
                    launcher.add(self.config, pending, {"identity": self.identity, "path": str(self.root / "a")})
            run.assert_not_called()
            owned.assert_not_called()

    def test_matching_clone_add_is_idempotent(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a"),
                 "ready": True, "clone": "https://example.com/repo.git"}
        with patch.object(launcher, "private_directory"):
            self.assertEqual(launcher.add(self.config, {self.identity: entry}, {
                "identity": self.identity, "path": entry["path"], "clone": entry["clone"],
            }), entry)

    def test_private_shell_can_find_the_prefix_installed_cli(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        args = launcher.sandbox_args(self.config, entry)
        self.assertIn("/opt/convoy/node_modules/.bin", args[args.index("PATH") + 1].split(":"))

    def test_project_has_private_passwd_and_group_records(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        args = launcher.sandbox_args(self.config, entry)
        self.assertIn(str(self.root / (self.identity + ".passwd")), args)
        self.assertIn(str(self.root / (self.identity + ".group")), args)

    def test_exclusive_lease_and_recovery_after_close(self):
        fd = launcher.lock_file(self.config, self.identity + ".lease", True)
        try:
            self.assertTrue(launcher.is_active(self.config, self.identity))
            with self.assertRaisesRegex(ValueError, "active"):
                launcher.lock_file(self.config, self.identity + ".lease", True)
        finally:
            os.close(fd)
        self.assertFalse(launcher.is_active(self.config, self.identity))

    def test_boundary_does_not_mount_control_home_root_or_sockets(self):
        entry = {"identity": self.identity, "uid": 20001, "path": str(self.root / "a")}
        args = launcher.sandbox_args(self.config, entry)
        for flag in ["--unshare-user", "--unshare-pid", "--unshare-ipc", "--die-with-parent", "--clearenv", "--new-session"]:
            self.assertIn(flag, args)
        self.assertNotIn("/", args)
        self.assertNotIn("/home/node", args)
        self.assertNotIn("/var/run/docker.sock", args)
        self.assertNotIn("--unshare-net", args)
        self.assertIn("/home/convoy", args)
        self.assertIn(entry["path"] + "-worktrees", args)

    def test_reuse_rejects_hardlinks(self):
        directory = self.root / "a"
        directory.mkdir()
        (directory / "original").write_text("private")
        os.link(directory / "original", directory / "alias")
        with self.assertRaisesRegex(ValueError, "hard-linked"):
            launcher.audit_tree(directory, os.getuid())

    def test_privilege_drop_clears_groups_before_uid_and_sets_no_new_privs(self):
        with patch.object(launcher.os, "setgroups") as groups, patch.object(launcher.os, "setgid") as gid, \
                patch.object(launcher.os, "setuid") as uid, patch.object(launcher.ctypes, "CDLL") as libc, \
                patch.object(launcher.os, "umask"):
            libc.return_value.prctl.return_value = 0
            launcher.drop_privileges(20001)
            groups.assert_called_once_with([])
            gid.assert_called_once_with(20001)
            uid.assert_called_once_with(20001)
            libc.return_value.prctl.assert_called_once_with(38, 1, 0, 0, 0)


class AccountStatusTests(unittest.TestCase):
    def test_recognized_status_and_safe_projection(self):
        self.assertEqual(launcher.account_result("codex", 0, "Logged in using ChatGPT\n"),
                         {"status": "signed-in", "method": "ChatGPT"})
        self.assertEqual(launcher.account_result("codex", 0, "Logged in using an API key - sk-secret"),
                         {"status": "signed-in", "method": "API key"})
        self.assertEqual(launcher.account_result("codex", 1, "Not logged in\n"), {"status": "signed-out"})
        self.assertEqual(launcher.account_result("claude-code", 0, json.dumps({"loggedIn": True, "email": "me@example.com", "token": "secret"})),
                         {"status": "signed-in", "account": "me@example.com"})
        self.assertEqual(launcher.account_result("claude-code", 1, '{"loggedIn":false}'), {"status": "signed-out"})
        for runtime, code, output in [("codex", 1, "broken: sk-secret"), ("codex", 1, "Logged in using ChatGPT"),
                                       ("claude-code", 2, '{"loggedIn":false}'), ("claude-code", 0, '[]')]:
            self.assertEqual(launcher.account_result(runtime, code, output), {"status": "unknown"})

    def test_codex_status_tolerates_startup_warning(self):
        self.assertEqual(launcher.account_result("codex", 1, "WARNING: could not create PATH aliases\nNot logged in\n"), {"status": "signed-out"})

    def test_sandbox_output_is_bounded_and_failures_are_unknown(self):
        entry = {"uid": 24001, "identity": "a" * 64, "path": "/project"}
        for script, expected in [("print('Logged in using ChatGPT')", "signed-in"),
                                  ("while True: print('x' * 4096, flush=True)", "unknown"),
                                  ("print('secret error'); raise SystemExit(1)", "unknown")]:
            with patch.object(launcher, "private_directory"), patch.object(launcher, "drop_privileges") as drop, \
                    patch.object(launcher, "detect_runtimes", return_value=["codex"]), \
                    patch.object(launcher, "sandbox_args", return_value=["/usr/bin/python3", "-c", script]) as sandbox:
                started = time.monotonic()
                result = launcher.account_status({"state": "/state"}, entry)
                self.assertLess(time.monotonic() - started, 2)
                self.assertEqual(result["codex"]["status"], expected)
                self.assertEqual(result["claude-code"], {"status": "unknown"})
                sandbox.assert_called_once_with({"state": "/state"}, entry)


if __name__ == "__main__":
    unittest.main()
