import importlib.util
import os
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


scripts = Path(__file__).parent
spec = importlib.util.spec_from_file_location("monitor", scripts / "desktop-memory-ci.py")
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)

TABLE = """
  44 43 1024 4096 /bin/sleep
  50  1 2048 9999 /System/Library/com.apple.WebKit.WebContent
  42  1 1024 999999999 /Applications/My Apps/Convoy.app/Contents/MacOS/convoy-desktop
  43 42 1024 4096 /bin/bash
  51 42 1024 4096 /System/Library/com.apple.WebKit.GPU
  60  1 1024 4096 /bin/node
  61 60 1024 4096 /bin/sleep
  99  1 9999999 9999999 /unrelated
"""


HOME = "/home/me/run"
MANAGED_TABLE = f"""
  10  1 1000 1 0:01.50 python3 monitor
  11 10 1000 1 0:01.00 node fixture.mjs {HOME}
  12 11 9000 1 0:09.00 convex-local-backend
  42 11 1024 1 0:02.00 /Applications/Convoy.app/Contents/MacOS/convoy-desktop
  43 42 1024 1 0:00.10 /bin/zsh -lc exec convoy environment desktop
  50  1 2048 1 0:03.00 node --import {HOME}/trust.mjs /cli/dist/src/commands/service/service-entrypoint.js
  51 50 4096 1 1:00:01.25 node --import {HOME}/trust.mjs /cli/dist/src/commands/project/worker.js
  52 51 8192 1 0:04.00 /opt/bin/claude --output-format stream-json
  53 52 1024 1 0:00.00 /bin/zsh -c ls
  60  1 8192 1 0:04.00 /opt/bin/opencode serve
  61  1 8192 1 0:04.00 /opt/bin/claude
  70  1 2048 1 0:00.00 /System/Library/com.apple.WebKit.WebContent
  54 51 1024 1 0:00.00 node --import {HOME}/trust.mjs /cli/dist/src/commands/project/worker.js
  80  1 2048 1 0:00.00 node /other/dist/src/commands/service/service-entrypoint.js
"""


# launcher.test.py covers the isolation launcher, not macOS process accounting or cutoffs.
class MonitorTest(unittest.TestCase):
    def test_process_scope_and_report(self):
        rows = monitor.snapshot(TABLE, 42, 60, lambda pid: None if pid == 50 else 512)
        self.assertEqual({row[0]: row[2] for row in rows}, {
            42: "desktop-main", 43: "desktop-child", 44: "desktop-child",
            50: "unattributed-webcontent", 51: "webkit-gpu",
            60: "cli-fixture", 61: "fixture-child",
        })
        monitor.check_limits(rows, 0)
        with self.assertRaisesRegex(RuntimeError, "RSS"):
            monitor.check_limits(monitor.snapshot(TABLE.replace("2048", "2097152"), 42, 60, lambda pid: None), 0)
        with self.assertRaisesRegex(RuntimeError, "footprint"):
            monitor.check_limits(monitor.snapshot(TABLE, 42, 60, lambda pid: 400000), 0)
        with self.assertRaisesRegex(RuntimeError, "swap"):
            monitor.check_limits(rows, 512)
        with self.assertRaisesRegex(RuntimeError, "Desktop"):
            monitor.snapshot(TABLE, 100, None, lambda pid: None)

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "idle.csv"
            monitor.write_sample(path, 1, rows, 22)
            report = subprocess.check_output([scripts / "desktop-memory-report.sh", path], text=True)
            self.assertIn("Processes (first/peak/last): 7/7/7", report)
            self.assertIn("RSS MiB (first/peak/last): 8.0/8.0/8.0", report)
            self.assertIn("Footprint incomplete (1 missing readings)", report)
            self.assertNotIn("Applications", path.read_text())

    # test_process_scope_and_report counts one fixture tree. Here the service and orphans live outside every tree.
    def test_managed_roles_leave_out_the_harness_and_find_orphans(self):
        known = {}
        rows = monitor.managed_rows(MANAGED_TABLE, HOME, 42, {61}, lambda pid: 512, known)
        self.assertEqual({row[0]: row[2] for row in rows}, {
            42: "desktop-main", 43: "desktop-child", 50: "cli-service", 51: "cli-worker", 52: "assistant", 53: "worker-child", 54: "worker-child",
            60: "orphan", 70: "webkit-webcontent",
        })
        # The same program only looks for the assistants, beside a project's worker.
        detect = MANAGED_TABLE + next(line for line in MANAGED_TABLE.splitlines() if "/project/worker." in line).replace("  51 ", "  55 ") + " detect\n"
        self.assertEqual({row[0]: row[2] for row in monitor.managed_rows(detect, HOME, 42, {61}, lambda pid: 512, {})}[55], "cli-detection")
        # Its assistant died: the shell goes to launchd and still counts, unlike another process with its number.
        later = MANAGED_TABLE.replace("  52 51 8192 1 0:04.00 /opt/bin/claude --output-format stream-json\n", "").replace("  53 52 ", "  53 1 ")
        self.assertEqual({row[0]: row[2] for row in monitor.managed_rows(later, HOME, 42, {61}, lambda pid: 512, known)}[53], "orphan")
        reused = later.replace("/bin/zsh -c ls", "/usr/bin/other")
        self.assertNotIn(53, {row[0] for row in monitor.managed_rows(reused, HOME, 42, {61}, lambda pid: 512, known)})
        self.assertEqual(monitor.cpu_seconds("1:00:01.25"), 3601.25)
        self.assertEqual(monitor.cpu_seconds("1-00:00:01"), 86401)

    def test_managed_summary_checks_retirement_and_growth(self):
        header = "sample,epoch,iso_time,pid,ppid,role,rss_kib,vsz_kib,footprint_kib,cpu_seconds,etime,swap_used_mib\n"
        def write(folder, late_worker, growth):
            events = ["epoch_ms,event,cycle,project,run,value", "899000,service,0,,,50"]
            samples = []
            for cycle in (1, 2):
                start = cycle * 1000
                events += [f"{start}000,phase,{cycle},,,alternate", f"{start}500,sent,{cycle},P00,r{cycle},", f"{start}500,wake,{cycle},P00,r{cycle},{cycle * 1000}", f"{start + 100}000,phase,{cycle},,,settled", f"{start + 101}000,subscriptions,{cycle},,,1"]
                if cycle == 1:
                    events.insert(1, "900000,phase,0,,,baseline")
                    # Two projects' workers start at once.
                    events += ["1001000,worker-start,,a,,", "1002000,worker-start,,b,,", "1003000,worker-online,,a,,", "1006000,worker-online,,b,,", "1007000,worker-online,,b,,"]
                    samples.append("0,905,x,50,1,cli-service,81920,1,40960,1,,0")
                samples.append(f"{cycle}1,{start + 5},x,51,50,cli-worker,204800,1,102400,50,,0")
                samples += [f"{cycle}2,{start + 110},x,50,1,cli-service,81920,1,{51200 + cycle * growth * 1024},1,,0"]
            if late_worker:
                samples += ["3,2112,x,50,1,cli-service,81920,1,133120,1,,0", "3,2112,x,51,50,cli-worker,1024,1,1024,0,,0"]
            (folder / "managed-1-events.csv").write_text("\n".join(events) + "\n")
            (folder / "managed-1.csv").write_text(header + "\n".join(samples) + "\n")
            (folder / "managed-1-runs.json").write_text('{"cycles": 2, "idleTimeout": 900, "workerStarts": 1, "problems": []}')
        with tempfile.TemporaryDirectory() as folder, patch.object(monitor, "REPORTS", Path(folder)):
            write(Path(folder), False, 1)
            text, problems = monitor.managed_summary([1])
            self.assertEqual(problems, [])
            self.assertIn("| Settled footprint, cycle 1 / 2 (MiB) | 51.0 / 52.0 |", text)
            self.assertIn("| Sent to run start, alternate, median / max (s) | 1.5 / 2.0 |", text)
            self.assertIn("| Worker start to online, median / max (s) | 3.0 / 4.0 |", text)
            self.assertIn("| Baseline footprint / RSS, before the first run (MiB) | 40.0 / 80.0 |", text)
            write(Path(folder), True, 40)
            text, problems = monitor.managed_summary([1])
            self.assertIn("cli-worker", " ".join(problems))
            self.assertIn("grew", " ".join(problems))
            self.assertIn("| Against the 100 MB target | 36.8 MB over |", text)

            # A reading that failed is no zero, and a run that stopped early still shows what it measured.
            write(Path(folder), False, 1)
            samples = (Path(folder) / "managed-1.csv").read_text()
            (Path(folder) / "managed-1.csv").write_text(samples.replace(",53248,1,,0", ",,1,,0") + "4,1006,x,51,50,cli-worker,1024,1,1024,0,,0\n4,1006,x,55,50,cli-worker,1024,1,1024,0,,0\n")
            (Path(folder) / "managed-1-runs.json").unlink()
            text, problems = monitor.managed_summary([1, 50])
            self.assertIn("| Settled footprint, cycle 1 / 2 (MiB) | 51.0 / not measured |", text)
            self.assertIn("| Samples without a complete footprint | 4 of 6 |", text)
            self.assertIn("no baseline", " ".join(monitor.managed_problems([{"phase": (0, "baseline"), "footprint": None, "roles": {}}], {}, [], {"cycles": 0, "idleTimeout": 900, "problems": []})))
            # A sample without the service is no small one, in RSS either; nor is one with another process in its role.
            for other in ("51,50,cli-worker", "77,1,cli-service"):
                write(Path(folder), False, 1)
                with (Path(folder) / "managed-1.csv").open("a") as samples:
                    samples.writelines(f"{number},2113,x,{other},1024,1,1024,0,,0\n" for number in (7, 8, 9))
                self.assertIn("| Settled RSS, last cycle (MiB) | 80.0 |", monitor.managed_summary([1])[0])
            # The service's own login check is no assistant that a project left behind, unlike one under another process.
            for parent, left in (("50", False), ("51", True)):
                write(Path(folder), False, 1)
                with (Path(folder) / "managed-1.csv").open("a") as samples:
                    samples.write(f"7,2113,x,50,1,cli-service,81920,1,53248,1,,0\n7,2113,x,90,{parent},assistant,1024,1,1024,0,,0\n")
                text, found = monitor.managed_summary([1])
                self.assertEqual("assistant still alive" in " ".join(found), left)
                self.assertEqual("| Processes: service-login-check, peak / settled | 1 / 1 |" in text, not left)
            # It asks for a few seconds at most, so one that stays is no login check (CR OS-3359 round 4 #13).
            for seconds, left in ((8, False), (60, True)):
                write(Path(folder), False, 1)
                with (Path(folder) / "managed-1.csv").open("a") as samples:
                    samples.writelines(f"{number},{2113 + at},x,50,1,cli-service,81920,1,53248,1,,0\n{number},{2113 + at},x,90,50,assistant,1024,1,1024,0,,0\n" for number, at in enumerate(range(0, seconds + 1, 2), 7))
                self.assertEqual("assistant still alive" in " ".join(monitor.managed_summary([1])[1]), left)
            # Desktop runs but no sample has it: the total would be too good.
            with (Path(folder) / "managed-1-events.csv").open("a") as events:
                events.write("899000,desktop,0,,,42\n")
            self.assertIn("| Against the 100 MB target | not measured |", monitor.managed_summary([1])[0])
            for problem in ("1 projects: did not finish", "50 projects: not measured"):
                self.assertIn(problem, " ".join(problems))

    # Closest is the summary above, of runs that got as far as measuring.
    def test_managed_run_that_cannot_start_shows_no_old_numbers(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(monitor, "REPORTS", Path(folder)), \
                patch.dict(os.environ, {"CONVOY_MEMORY_LOCAL": "1", "CONVOY_MEMORY_ROOT": folder}), patch.object(monitor.sys, "argv", ["x", "managed", "1"]), \
                patch.object(monitor, "machine", return_value="new build\n"), patch.object(monitor, "backend_binary", side_effect=OSError("no download")):
            for old in ("managed-1.csv", "managed-1-events.csv", "managed-1-runs.json"):
                (Path(folder) / old).write_text("old")
            with self.assertRaisesRegex(OSError, "no download"):
                monitor.run("managed")
            summary = (Path(folder) / "managed-summary.md").read_text()
            self.assertIn("- Stopped: no download", summary)
            self.assertNotIn("No criterion missed", summary)
            self.assertFalse((Path(folder) / "managed-1.csv").exists())
            with patch.object(monitor, "machine", side_effect=OSError("no git")), self.assertRaisesRegex(OSError, "no git"):
                monitor.run("managed")
            self.assertNotIn("new build", (Path(folder) / "managed-summary.md").read_text())

    # Closest is the one above, which never starts; here the first count hangs (CR OS-3359 round 4 #12).
    def test_managed_run_that_hangs_leaves_the_other_count(self):
        def fixture(command, **options):
            hangs = command[6] == "1"
            process = Mock(returncode=None)
            process.poll.side_effect = lambda: process.returncode
            class Run:
                def __enter__(self):
                    process.returncode = None if hangs else 0
                    return process
                def __exit__(self, *_):
                    process.returncode = -9 if hangs else 0
            return Run()
        clock = iter(range(0, 10**9, 10**5))
        with tempfile.TemporaryDirectory() as folder, patch.object(monitor, "REPORTS", Path(folder)), patch.object(monitor, "managed_root", return_value=Path(folder)), \
                patch.object(monitor, "machine", return_value=""), patch.object(monitor, "backend_binary", return_value="backend"), patch.object(monitor, "footprint_reader"), \
                patch.object(monitor, "desktop_executable", return_value="none"), patch.object(monitor, "managed_table", return_value=""), patch.object(monitor, "swap_now", return_value=0), \
                patch.object(monitor.time, "monotonic", side_effect=lambda: next(clock)), patch.object(monitor.time, "sleep"), \
                patch.object(monitor, "managed", side_effect=fixture) as started:
            with self.assertRaisesRegex(RuntimeError, "with 1 projects failed"):
                monitor.run_managed("managed-smoke", [1, 50])
            self.assertEqual([call.args[0][6] for call in started.call_args_list], ["1", "50"])

    # Closest is the stuck fixture below, whose process still runs.
    def test_what_a_crashed_fixture_started_ends_with_it(self):
        with monitor.managed(["sh", "-c", "sleep 60 & echo $!; exit 1"], stdout=subprocess.PIPE, text=True) as child:
            left = int(child.stdout.readline())
            child.wait()
            os.kill(left, 0)
        for _ in range(50):
            state = subprocess.run(["ps", "-o", "stat=", "-p", str(left)], capture_output=True, text=True).stdout.strip()
            if not state or state.startswith("Z"):
                return
            monitor.time.sleep(0.1)
        os.kill(left, 9)
        self.fail("still alive")

    def test_stuck_fixture_stops_early_with_partial_results(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(monitor, "REPORTS", Path(folder)), \
                patch.object(monitor.subprocess, "check_output", return_value=TABLE), \
                patch.object(monitor, "swap_now", return_value=20), \
                patch.object(monitor.time, "monotonic", side_effect=[0, 0, 61, 1801]), \
                patch.object(monitor.time, "sleep"):
            desktop = Mock(pid=42)
            desktop.poll.return_value = None
            fixture = Mock(pid=60)
            fixture.poll.side_effect = [None, None, 1]
            with self.assertRaisesRegex(RuntimeError, "progress"):
                monitor.measure("workload", 1800, 20, lambda pid: 1, desktop, fixture)
            self.assertIn("cli-fixture", (Path(folder) / "workload.csv").read_text())

    @patch.dict(monitor.os.environ, {"CONVOY_MEMORY_LOCAL": ""})
    def test_no_local_launch(self):
        with patch.dict(os.environ, {"RUNNER_ENVIRONMENT": "self-hosted"}), patch.object(monitor, "managed") as start:
            for name in ("smoke", "configured-idle", "managed"):
                with self.assertRaisesRegex(RuntimeError, "GitHub-hosted Mac"):
                    monitor.run(name)
            start.assert_not_called()

    def test_configured_idle_allows_no_webview_and_no_agent(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            check = monitor.configured_idle(home, others={50})
            config = home / ".config/convoy"
            profiles = tomllib.loads((config / "config.toml").read_text())["profiles"]
            self.assertEqual(len({profile["api_key"] for profile in profiles.values()}), 2)
            check(TABLE)
            with self.assertRaisesRegex(RuntimeError, "webview"):
                check(TABLE + "  70  1 2048 9999 /System/Library/com.apple.WebKit.WebContent\n")
            (config / "logs").mkdir()
            (config / "logs/desktop-agent-test.log").touch()
            with self.assertRaisesRegex(RuntimeError, "agent"):
                check(TABLE)

    @unittest.skipUnless(sys.platform == "darwin", "Darwin process metrics")
    def test_native_metrics(self):
        self.assertGreater(monitor.footprint_reader()(os.getpid()), 0)
        self.assertGreaterEqual(monitor.swap_now(), 0)

    def test_failed_run_reaps_owned_group(self):
        with self.assertRaisesRegex(RuntimeError, "cutoff"):
            with monitor.managed([sys.executable, "-c", "import time; time.sleep(30)"]) as child:
                raise RuntimeError("cutoff")
        self.assertIsNotNone(child.returncode)

    def test_swap_and_dispatch_inputs(self):
        self.assertEqual(monitor.swap_mib("total = 1024.00M  used = 12.50M  free = 1011.50M"), 12.5)
        with self.assertRaisesRegex(RuntimeError, "swap"):
            monitor.swap_mib("")
        with self.assertRaises(ValueError):
            monitor.profile("unbounded")
        self.assertEqual(monitor.profile("idle")[1], 0)
        self.assertEqual(monitor.profile("configured-idle"), (7200, 0, 0))
        self.assertEqual(monitor.profile("endurance")[1], 18000)


if __name__ == "__main__":
    unittest.main()
