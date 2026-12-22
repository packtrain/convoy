import csv
import ctypes
import os
import plistlib
import re
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parent
REPORTS = Path("memory-results")


def profile(name):
    windows = {
        "smoke": (30, 30, 30),
        "idle": (7200, 0, 0),
        "configured-idle": (7200, 0, 0),
        "stress": (60, 1800, 60),
        "endurance": (60, 18000, 60),
    }
    if name not in windows:
        raise ValueError("Unknown test profile")
    return windows[name]


def swap_mib(output):
    used = re.search(r"used\s*=\s*([\d.]+)M", output)
    if not used:
        raise RuntimeError("Cannot read system swap")
    return float(used[1])


def swap_now():
    return swap_mib(subprocess.check_output(["sysctl", "-n", "vm.swapusage"], text=True, timeout=4))


class RusageInfoV0(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (field, ctypes.c_uint64) for field in (
            "user_time", "system_time", "pkg_idle_wkups", "interrupt_wkups", "pageins",
            "wired_size", "resident_size", "phys_footprint", "proc_start_abstime", "proc_exit_abstime",
        )
    ]


def footprint_reader():
    read_usage = ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage
    read_usage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.POINTER(RusageInfoV0)]

    def read(pid):
        usage = RusageInfoV0()
        if read_usage(pid, 0, ctypes.byref(usage)) == 0 and usage.phys_footprint:
            return usage.phys_footprint // 1024
        return None

    return read


def snapshot(table, desktop, fixture, footprint):
    processes = {}
    for line in table.splitlines():
        if line.strip():
            pid, parent, rss, vsz, command = line.split(None, 4)
            processes[int(pid)] = (int(parent), int(rss), int(vsz), command)
    if desktop not in processes:
        raise RuntimeError("Desktop missing from process table")
    rows = []
    for pid, (parent, rss, vsz, command) in processes.items():
        ancestor = pid
        seen = set()
        while ancestor in processes and ancestor not in (desktop, fixture) and ancestor not in seen:
            seen.add(ancestor)
            ancestor = processes[ancestor][0]
        webkit = re.search(r"WebKit\.(WebContent|GPU|Networking)", command)
        if pid == desktop:
            role = "desktop-main"
        elif pid == fixture:
            role = "cli-fixture"
        elif webkit:
            prefix = "webkit" if ancestor == desktop else "unattributed"
            role = f"{prefix}-{webkit[1].lower()}"
        elif ancestor == desktop:
            role = "desktop-child"
        elif ancestor == fixture:
            role = "fixture-child"
        else:
            continue
        rows.append((pid, parent, role, rss, vsz, footprint(pid)))
    return rows


def check_limits(rows, swap_growth):
    for index, label in ((3, "RSS"), (5, "footprint")):
        if sum(row[index] or 0 for row in rows) >= 2 * 1024 * 1024:
            raise RuntimeError(f"Combined {label} reached 2 GiB")
    if swap_growth >= 512:
        raise RuntimeError("System swap grew by at least 512 MiB")


def write_sample(path, number, rows, swap):
    epoch = int(time.time())
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))
    with path.open("a", newline="") as output:
        writer = csv.writer(output, lineterminator="\n")
        if output.tell() == 0:
            writer.writerow("sample,epoch,iso_time,pid,ppid,role,rss_kib,vsz_kib,footprint_kib,cpu_pct,etime,swap_used_mib".split(","))
        for row in rows:
            writer.writerow([number, epoch, stamp, *row, None, None, swap])


@contextmanager
def managed(command, **options):
    child = subprocess.Popen(command, start_new_session=True, **options)
    try:
        yield child
    finally:
        if child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        child.wait(timeout=5)


@contextmanager
def configured_idle(home, env):
    directory = home / ".config/convoy"
    command = ["node", "--max-old-space-size=128", SCRIPTS / "desktop-memory-profiles.mjs", home]
    with managed(command, env=env) as feed:
        deadline = time.monotonic() + 10
        while not (directory / "config.toml").exists():
            if feed.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Could not prepare temporary profiles")
            time.sleep(0.1)

        def check(elapsed):
            if feed.poll() is not None:
                raise RuntimeError("Loopback thread feed exited")
            if any((directory / "logs").glob("desktop-agent-*.log")):
                raise RuntimeError("Unexpected agent launch during configured idle")
            if elapsed >= 30:
                try:
                    age = time.time() - (home / "subscribed").stat().st_mtime
                except FileNotFoundError:
                    age = float("inf")
                if age > 15:
                    raise RuntimeError("Expected two live tray subscriptions")

        yield check


def measure(phase, duration, baseline, footprint, desktop, fixture=None, check_idle=None):
    print(f"Measuring {phase} for {duration}s", flush=True)
    started = time.monotonic()
    number = 0
    cycles = REPORTS / "cycles.csv"
    size = last_progress = 0
    saw_content = False
    while True:
        if desktop.poll() is not None:
            raise RuntimeError(f"Desktop exited during {phase}: {desktop.returncode}")
        elapsed = time.monotonic() - started
        if fixture and cycles.exists() and cycles.stat().st_size > size:
            size = cycles.stat().st_size
            last_progress = elapsed
        if fixture and elapsed - last_progress >= 60:
            raise RuntimeError("No workload progress for 60 seconds")
        if fixture and fixture.poll() is not None:
            if fixture.returncode or elapsed < duration - 1 or not size:
                raise RuntimeError(f"Workload exited unexpectedly: {fixture.returncode}")
            break
        if fixture and elapsed > duration + 30:
            raise RuntimeError("Workload failed to finish")
        table = subprocess.check_output(["ps", "-ww", "-axo", "pid=,ppid=,rss=,vsz=,comm="], text=True, timeout=4)
        rows = snapshot(table, desktop.pid, fixture.pid if fixture else None, footprint)
        swap = swap_now()
        number += 1
        write_sample(REPORTS / f"{phase}.csv", number, rows, swap)
        check_limits(rows, swap - baseline)
        if check_idle:
            check_idle(elapsed)
        if phase == "idle":
            saw_content |= any(row[2].endswith("-webcontent") for row in rows)
            if elapsed >= 30 and not saw_content:
                raise RuntimeError("No WebKit content process observed during startup")
        if not fixture and elapsed >= duration:
            break
        time.sleep(2)


def run(name):
    idle, workload, settle = profile(name)
    if sys.platform != "darwin" or os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("Only run Desktop on a GitHub-hosted Mac")
    contents = SCRIPTS.parent / "src-tauri/target/release/bundle/macos/Convoy.app/Contents"
    executable = plistlib.loads((contents / "Info.plist").read_bytes())["CFBundleExecutable"]
    footprint = footprint_reader()
    baseline = swap_now()
    with tempfile.TemporaryDirectory() as home:
        env = {"HOME": home, "PATH": os.environ["PATH"], "TMPDIR": tempfile.gettempdir(), "LANG": "en_US.UTF-8"}
        profiles = nullcontext()
        if name == "configured-idle":
            env["SHELL"] = "/usr/bin/false"
            profiles = configured_idle(Path(home), env)
        with profiles as check_idle, managed(
            [contents / "MacOS" / executable], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        ) as desktop:
            measure("idle", idle, baseline, footprint, desktop, check_idle=check_idle)
            if workload:
                command = ["node", "--max-old-space-size=192", "--import", "tsx", SCRIPTS / "desktop-memory-workload.mjs", str(workload)]
                with (REPORTS / "cycles.csv").open("w") as cycles, managed(command, env=env, stdout=cycles) as fixture:
                    measure("workload", workload, baseline, footprint, desktop, fixture)
                measure("settled", settle, baseline, footprint, desktop)


if __name__ == "__main__":
    REPORTS.mkdir(exist_ok=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        run(sys.argv[1])
    except BaseException as error:
        (REPORTS / "status.txt").write_text(f"Stopped: {error}\n")
        raise
    result = "Completed offline test."
    if sys.argv[1] == "configured-idle":
        result = "Completed configured idle with two simulated tray subscriptions and no agent starts."
    (REPORTS / "status.txt").write_text(f"{result} Real connected idle and live runs remain unverified.\n")
