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

    def test_no_local_launch(self):
        with patch.dict(os.environ, {"RUNNER_ENVIRONMENT": "self-hosted"}), patch.object(monitor, "managed") as start:
            for name in ("smoke", "configured-idle"):
                with self.assertRaisesRegex(RuntimeError, "GitHub-hosted Mac"):
                    monitor.run(name)
            start.assert_not_called()

    def test_configured_idle_requires_live_subscriptions_and_stopped_agents(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            with monitor.configured_idle(home, {"HOME": folder, "PATH": os.environ["PATH"]}) as check:
                config = home / ".config/convoy"
                profiles = tomllib.loads((config / "config.toml").read_text())["profiles"]
                self.assertEqual(len(profiles), 2)
                self.assertEqual(len({profile["api_key"] for profile in profiles.values()}), 2)
                for profile in profiles.values():
                    self.assertRegex(profile["url"], r"^http://127\.0\.0\.1:\d+$")
                check(0)
                with self.assertRaisesRegex(RuntimeError, "subscriptions"):
                    check(31)
                heartbeat = home / "subscribed"
                heartbeat.touch()
                check(31)
                os.utime(heartbeat, (1, 1))
                with self.assertRaisesRegex(RuntimeError, "subscriptions"):
                    check(60)
                heartbeat.touch()
                (config / "logs").mkdir()
                (config / "logs/desktop-agent-test.log").touch()
                with self.assertRaisesRegex(RuntimeError, "agent"):
                    check(61)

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
