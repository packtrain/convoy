import csv
import ctypes
import hashlib
import json
import os
import platform
import plistlib
import re
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from contextlib import contextmanager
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


HEADER = "sample,epoch,iso_time,pid,ppid,role,rss_kib,vsz_kib,footprint_kib,cpu_pct,etime,swap_used_mib"
# Cycles, project switches a cycle, then seconds: baseline, settled window, idle timeout to wait out (0 skips it).
MANAGED = {"managed": (3, 20, 120, 300, 900), "managed-smoke": (1, 4, 20, 30, 0)}
MANAGED_COUNTS = (1, 50)
TARGET_BYTES = 100 * 1000 * 1000
# More than this from the first settled window to the last, rising every cycle, counts as growth.
GROWTH_KIB = 10 * 1024
# The service gives a login check 8 seconds; a sample comes every 2.
LOGIN_CHECK_SECONDS = 20
BACKEND = "https://github.com/get-convex/convex-backend/releases/download/precompiled-2026-12-21-26984c6/convex-local-backend-{}.zip"
BACKEND_SHA256 = {
    "aarch64-apple-darwin": "8cd3d17bde397cea7fdd1e44e9ddba552c361b54491cdbd87f546044a6009f0a",
    "x86_64-apple-darwin": "4935aa60628ed4dbb14456b1921f56589eb70adfe1e8c332c92ad74e27c52caf",
    "aarch64-unknown-linux-gnu": "bb228c5c4645cc82b5ef0a59edb7ff3fd3649f23c8cbf0d18a27093f2bbd6b24",
}
ASSISTANTS = {"claude", "codex", "opencode", "cursor-agent", "agy", "copilot"}


def swap_mib(output):
    used = re.search(r"used\s*=\s*([\d.]+)M", output)
    if not used:
        raise RuntimeError("Cannot read system swap")
    return float(used[1])


def swap_now():
    if sys.platform != "darwin":  # debugging the managed scenario on Linux
        return 0
    return swap_mib(subprocess.check_output(["sysctl", "-n", "vm.swapusage"], text=True, timeout=4))


class RusageInfoV0(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (field, ctypes.c_uint64) for field in (
            "user_time", "system_time", "pkg_idle_wkups", "interrupt_wkups", "pageins",
            "wired_size", "resident_size", "phys_footprint", "proc_start_abstime", "proc_exit_abstime",
        )
    ]


def pss(pid):
    try:
        return int(re.search(r"^Pss:\s+(\d+)", Path(f"/proc/{pid}/smaps_rollup").read_text(), re.M)[1])
    except (OSError, TypeError):
        return None


def footprint_reader():
    if sys.platform != "darwin":
        return pss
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


def check_limits(rows, swap_growth, swap_limit=512, memory_gib=2):
    for index, label in ((3, "RSS"), (5, "footprint")):
        if sum(row[index] or 0 for row in rows) >= memory_gib * 1024 * 1024:
            raise RuntimeError(f"Combined {label} reached {memory_gib} GiB")
    if swap_growth >= swap_limit:
        raise RuntimeError(f"System swap grew by at least {swap_limit} MiB")


def cpu_seconds(value):
    days, _, clock = value.rpartition("-")
    seconds = 0.0
    for part in clock.split(":"):
        seconds = seconds * 60 + float(part)
    return seconds + int(days or 0) * 86400


def managed_rows(table, home, desktop, others, footprint, known):
    """Roles for the managed scenario: its service, workers and assistants, wherever they hang in the process tree.
    `known` carries the commands from sample to sample, to recognize a process whose parent died."""
    processes = {}
    for line in table.splitlines():
        if line.strip():
            pid, parent, rss, vsz, cpu, command = line.split(None, 5)
            processes[int(pid)] = (int(parent), int(rss), int(vsz), cpu_seconds(cpu), command)
    roles = {}

    def role(pid):
        if pid not in processes:
            return None
        if pid in roles:
            return roles[pid]
        parent, command = processes[pid][0], processes[pid][4]
        roles[pid] = None  # a parent loop ends here
        webkit = re.search(r"WebKit\.(WebContent|GPU|Networking)", command)
        words = [word.rsplit("/", 1)[-1] for word in command.split()[:3]]
        assistant = words and (words[0] in ASSISTANTS or words[0] == "node" and any(word in ASSISTANTS for word in words[1:]))
        if pid == desktop:
            found = "desktop-main"
        # A child that has not started its own program yet still shows its parent's command.
        elif home in command and "service-entrypoint." in command and role(parent) != "cli-service":
            found = "cli-service"
        elif home in command and "/project/worker." in command and role(parent) not in ("cli-worker", "cli-detection"):
            found = "cli-detection" if command.endswith(" detect") else "cli-worker"
        elif webkit:
            found = None if pid in others else f"webkit-{webkit[1].lower()}"
        else:
            above = role(parent)
            if above in ("cli-service", "cli-worker", "cli-detection", "assistant", "worker-child", "service-child"):
                found = "assistant" if assistant else "service-child" if above.startswith(("cli-service", "service")) else "worker-child"
            elif above in ("desktop-main", "desktop-child"):
                found = "desktop-child"
            else:
                left = parent == 1 and pid not in others and (assistant or known.get(pid) == command)
                found = "orphan" if left or above == "orphan" else None
        roles[pid] = found
        return found

    rows = [(pid, parent, role(pid), rss, vsz, footprint(pid), cpu)
            for pid, (parent, rss, vsz, cpu, _) in processes.items() if role(pid)]
    known.clear()
    known.update({row[0]: processes[row[0]][4] for row in rows if not row[2].startswith("webkit")})
    return rows


def write_sample(path, number, rows, swap):
    epoch = int(time.time())
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))
    with path.open("a", newline="") as output:
        writer = csv.writer(output, lineterminator="\n")
        if output.tell() == 0:
            writer.writerow((HEADER if len(rows[0]) < 7 else HEADER.replace("cpu_pct", "cpu_seconds")).split(","))
        for row in rows:
            writer.writerow([number, epoch, stamp, *row[:6], row[6] if len(row) > 6 else None, None, swap])


@contextmanager
def managed(command, **options):
    child = subprocess.Popen(command, start_new_session=True, **options)
    try:
        yield child
    finally:
        # Also after a crash, which leaves its children running. macOS refuses a group of only ended processes.
        if child.poll() != 0:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        child.wait(timeout=5)


def process_table():
    return subprocess.check_output(["ps", "-ww", "-axo", "pid=,ppid=,rss=,vsz=,comm="], text=True, timeout=4)


def web_contents(table):
    return {int(line.split(None, 1)[0]) for line in table.splitlines() if "WebKit.WebContent" in line}


def configured_idle(home, others):
    """Saves two profiles, then checks that Desktop starts neither a webview nor an agent."""
    directory = home / ".config/convoy"
    directory.mkdir(parents=True)
    (directory / "config.toml").write_text("\n".join(
        f'[profiles.{key}]\nname = "{key}"\nurl = "http://127.0.0.1:9"\napi_key = "{key}"\nproject_id = "{key}"\npaths = []\n'
        for key in ("idle-one", "idle-two")
    ))

    def check(table):
        if web_contents(table) - others:
            raise RuntimeError("Unexpected webview while no window is open")
        if any((directory / "logs").glob("desktop-agent-*.log")):
            raise RuntimeError("Unexpected agent launch during configured idle")

    return check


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
        table = process_table()
        rows = snapshot(table, desktop.pid, fixture.pid if fixture else None, footprint)
        swap = swap_now()
        number += 1
        write_sample(REPORTS / f"{phase}.csv", number, rows, swap)
        check_limits(rows, swap - baseline)
        if check_idle:
            check_idle(table)
        elif phase == "idle":  # an empty home opens onboarding
            saw_content |= any(row[2].endswith("-webcontent") for row in rows)
            if elapsed >= 30 and not saw_content:
                raise RuntimeError("No WebKit content process observed during startup")
        if not fixture and elapsed >= duration:
            break
        time.sleep(2)


def managed_table():
    return subprocess.check_output(["ps", "-ww", "-axo", "pid=,ppid=,rss=,vsz=,time=,args="], text=True, timeout=4)


def managed_root():
    """A short, link-free path: the service's socket path has a length limit, and it refuses a linked home."""
    root = Path(os.getenv("CONVOY_MEMORY_ROOT") or Path.home() / "tmp/convoy/desktop-memory")
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    return root


def backend_binary(root):
    target = {"arm64": "aarch64"}.get(platform.machine(), platform.machine()) + ("-apple-darwin" if sys.platform == "darwin" else "-unknown-linux-gnu")
    if target not in BACKEND_SHA256:
        raise RuntimeError(f"No pinned Convex backend for {target}")
    folder = root / "convex-backend"
    binary = folder / "convex-local-backend"
    if not binary.exists():
        folder.mkdir(parents=True, exist_ok=True)
        archive = folder / "backend.zip"
        urllib.request.urlretrieve(BACKEND.format(target), archive)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != BACKEND_SHA256[target]:
            raise RuntimeError("Unexpected Convex backend download")
        zipfile.ZipFile(archive).extract(binary.name, folder)
        binary.chmod(0o755)
    return binary


def machine(name, root):
    """What to repeat the run with, as Markdown."""
    def read(*command):
        try:
            return subprocess.check_output(command, text=True, timeout=30, stderr=subprocess.DEVNULL, env={**os.environ, "HOME": str(root)}).strip().splitlines()[-1]
        except (OSError, IndexError, subprocess.SubprocessError):
            return "unknown"
    mac = sys.platform == "darwin"
    memory = int(read("sysctl", "-n", "hw.memsize")) if mac else os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    commit = read("git", "-C", str(SCRIPTS), "rev-parse", "HEAD")
    cycles, switches, baseline, settle, idle = MANAGED[name]
    return "\n".join(f"- {key}: {value}" for key, value in {
        "Commit": commit if read("git", "-C", str(SCRIPTS.parents[1]), "status", "--porcelain", ".") == "unknown" else f"{commit} with uncommitted changes",
        "Convoy CLI": json.loads((SCRIPTS.parents[1] / "cli/package.json").read_text())["version"],
        "Claude Code": read(os.environ.get("MEMORY_CLAUDE", "claude"), "--version"),
        "OpenCode": read(os.environ.get("MEMORY_OPENCODE", "opencode"), "--version"),
        "Node": read("node", "--version"),
        "System": f"{'macOS ' + platform.mac_ver()[0] if mac else 'Linux, without Desktop: not a Mac result'}, {platform.machine()}, {read('sysctl', '-n', 'machdep.cpu.brand_string') if mac else ''} {os.cpu_count()} cores, {memory / 1024 ** 3:.0f} GB",
        "Workload": f"{name}: {cycles} cycles of {switches} switches, {baseline} s baseline, {settle} s settled, {idle} s idle timeout",
    }.items()) + "\n"


def desktop_executable():
    contents = SCRIPTS.parent / "src-tauri/target/release/bundle/macos/Convoy.app/Contents"
    return contents / "MacOS" / plistlib.loads((contents / "Info.plist").read_bytes())["CFBundleExecutable"]


def last_event(path, name):
    found = [line.split(",") for line in path.read_text().splitlines() if f",{name}," in line] if path.exists() else []
    return found[-1][5] if found else None


def run_managed(name, counts):
    """Every project count on the same machine, one after the other. The fixture makes the work and checks the runs."""
    cycles, switches, baseline, settle, idle = MANAGED[name]
    for old in REPORTS.glob("managed-*"):
        old.unlink()
    root = managed_root()
    (REPORTS / "managed-machine.md").write_text(machine(name, root))
    binary = backend_binary(root)
    footprint = footprint_reader()
    app = desktop_executable() if sys.platform == "darwin" else "none"
    failed = []
    for count in counts:
        others = {int(line.split(None, 1)[0]) for line in managed_table().splitlines() if line.strip()}
        swap_before = swap_now()
        events, samples = REPORTS / f"managed-{count}-events.csv", REPORTS / f"managed-{count}.csv"
        # About twice what a run takes: a scenario that hangs must not use up the job's time.
        deadline = time.monotonic() + 900 + baseline + 20 * count + cycles * (600 + settle + idle + 60)
        home, known = tempfile.mkdtemp(dir=root, prefix=f"{count}-"), {}
        command = ["node", SCRIPTS / "desktop-memory-managed.mjs", home, REPORTS.resolve(), binary, app,
                   *map(str, (count, cycles, switches, baseline, settle, idle))]
        try:
            with managed(command) as fixture:
                number = 0
                while fixture.poll() is None:
                    if time.monotonic() > deadline:
                        print(f"The run with {count} projects hangs", flush=True)
                        break  # and is killed, so it counts as failed
                    number += 1
                    rows = managed_rows(managed_table(), home, int(last_event(events, "desktop") or 0), others, footprint, known)
                    if rows:
                        swap = swap_now()
                        write_sample(samples, number, rows, swap)
                        # The backend and the stand-ins need memory too, on a runner with 7 GB.
                        # Six projects at once are six workers and six assistants.
                        check_limits(rows, swap - swap_before, 2048, 5)
                    time.sleep(2)
        finally:
            # After a failure the service is still there, in its own process group. Its worker ends with it.
            for row in managed_rows(managed_table(), home, 0, others, lambda pid: None, known):
                if row[2] == "cli-service":
                    os.kill(row[0], signal.SIGTERM)
                    time.sleep(10)
            shutil.rmtree(home, ignore_errors=True)
        # The other count is still worth its hour.
        if fixture.returncode:
            failed.append(str(count))
    if failed:
        raise RuntimeError(f"The run with {' and '.join(failed)} projects failed. See the log above")


def read_samples(count, phases, required):
    """Per sample its phase, RSS, footprint (None when a reading failed or a `required` process is missing) and process count by role; and each process's CPU seconds by phase."""
    samples, cpu, checks = {}, {}, {}
    with (REPORTS / f"managed-{count}.csv").open() as source:
        for row in csv.DictReader(source):
            at = int(row["epoch"])
            phase = next((phase[1:] for phase in reversed(phases) if phase[0] <= at), None)
            if not phase:
                continue
            sample = samples.setdefault(row["sample"], {"phase": phase, "rss": 0, "footprint": 0, "roles": {}, "found": set(), "swap": float(row["swap_used_mib"])})
            sample["rss"] += int(row["rss_kib"])
            sample["footprint"] = sample["footprint"] + int(row["footprint_kib"]) if row["footprint_kib"] and sample["footprint"] is not None else None
            sample["found"].add((row["role"], row["pid"]))
            # Every five minutes the service asks the assistants whether they are logged in; only workers start one for a project.
            role = row["role"]
            if role == "assistant" and ("cli-service", row["ppid"]) in required:
                first, last = checks.get(row["pid"], (at, at))
                # Long unseen, it is another process with that number.
                first = at if at - last > LOGIN_CHECK_SECONDS else first
                checks[row["pid"]] = first, at
                if at - first <= LOGIN_CHECK_SECONDS:
                    role = "service-login-check"
            sample["roles"][role] = sample["roles"].get(role, 0) + 1
            if row["cpu_seconds"]:
                cpu.setdefault((phase, row["pid"]), []).append((at, float(row["cpu_seconds"])))
    for sample in samples.values():
        if not required <= sample.pop("found"):
            sample["rss"] = sample["footprint"] = None
    return list(samples.values()), cpu


def middle(group, key):
    """In MiB, or None without a complete reading."""
    values = [sample[key] for sample in group if sample[key] is not None]
    return round(statistics.median(values) / 1024, 1) if values else None


def managed_problems(samples, settled, medians, runs):
    """What missed an acceptance criterion, besides what the fixture found."""
    problems = list(runs["problems"]) if runs else ["did not finish"]
    most = max(sample["roles"].get("cli-worker", 0) for sample in samples)
    if runs and runs.get("workerStarts") and not most:
        problems.append("no sample has a worker")
    for cycle, group in settled.items():
        left = {role for sample in group for role in sample["roles"] if role in ("cli-worker", "assistant", "orphan", "worker-child")}
        if left:
            problems.append(f"{', '.join(sorted(left))} still alive in the settled window of cycle {cycle}")
    if runs and runs["idleTimeout"]:
        if middle([sample for sample in samples if sample["phase"][1] == "baseline"], "footprint") is None:
            problems.append("no baseline")
        problems += [f"cycle {cycle} has no settled footprint" for cycle in range(1, runs["cycles"] + 1) if middle(settled.get(cycle, []), "footprint") is None]
    if None not in medians and len(medians) > 1 and medians == sorted(medians) and (medians[-1] - medians[0]) * 1024 > GROWTH_KIB:
        problems.append(f"settled footprint grew from {medians[0]} to {medians[-1]} MiB")
    return problems


def managed_column(count):
    """One project count: its table column by row name, and its problems."""
    path = REPORTS / f"managed-{count}-runs.json"
    runs = json.loads(path.read_text()) if path.exists() else None
    try:
        events = [line.split(",") for line in (REPORTS / f"managed-{count}-events.csv").read_text().splitlines()[1:]]
        phases = sorted((int(at) / 1000, int(cycle), value) for at, event, cycle, _, _, value in events if event == "phase")
        # The fixture records which processes these are; on Linux there is no Desktop.
        recorded = {event[1]: event[5] for event in events}
        required = {("cli-service", recorded.get("service"))} | ({("desktop-main", recorded["desktop"])} if "desktop" in recorded else set())
        samples, cpu = read_samples(count, phases, required)
    except FileNotFoundError:
        samples = []
    if not samples:
        return {}, ["not measured"]
    settled = {}
    for sample in samples:
        if sample["phase"][1] == "settled":
            settled.setdefault(sample["phase"][0], []).append(sample)
    settled = dict(sorted(settled.items()))
    medians = [middle(group, "footprint") for group in settled.values()]
    last = list(settled.values())[-1] if settled else []
    baseline = [sample for sample in samples if sample["phase"][1] == "baseline"]
    window = [readings for (phase, _), readings in cpu.items() if last and phase == last[0]["phase"]]
    length = max((readings[-1][0] - readings[0][0] for readings in window), default=0)
    sent = {run: [name for start, _, name in phases if start * 1000 <= int(at)][-1] for at, event, _, _, run, _ in events if event == "sent"}
    wakes, starts, started = {}, [], {}
    for at, event, _, project, run, value in events:
        if event == "wake":
            wakes.setdefault(sent[run], []).append(int(value) / 1000)
        elif event == "worker-start":
            started[project] = int(at)
        elif event == "worker-online" and project in started:
            starts.append((int(at) - started.pop(project)) / 1000)
    subscriptions = [int(value) for _, event, _, _, _, value in events if event == "subscriptions"]
    gap = medians[-1] * 1024 * 1024 - TARGET_BYTES if medians and medians[-1] is not None else None
    peak = lambda key: shown(max((round(sample[key] / 1024, 1) for sample in samples if sample[key] is not None), default=None))
    shown = lambda value: "not measured" if value is None else str(value)
    pair = lambda values: f"{statistics.median(values):.1f} / {max(values):.1f}" if values else "none"
    column = {
        "Baseline footprint / RSS, before the first run (MiB)": f"{shown(middle(baseline, 'footprint'))} / {shown(middle(baseline, 'rss'))}",
        f"Settled footprint, cycle {' / '.join(map(str, settled)) or 'none'} (MiB)": " / ".join(map(shown, medians)) or "not measured",
        "Settled RSS, last cycle (MiB)": shown(middle(last, "rss")),
        "Against the 100 MB target": "not measured" if gap is None else f"{abs(gap) / 1e6:.1f} MB {'over' if gap > 0 else 'under'}",
        "Peak RSS / footprint (MiB)": f"{peak('rss')} / {peak('footprint')}",
        "Samples without a complete footprint": f"{sum(sample['footprint'] is None for sample in samples)} of {len(samples)}",
        "CPU in the last settled window (% of one core)": f"{100 * sum(readings[-1][1] - readings[0][1] for readings in window) / length:.2f}" if length else "not measured",
        **{f"Sent to run start, {name}, median / max (s)": pair(values) for name, values in wakes.items()},
        "Worker start to online, median / max (s)": pair(starts),
        "Service connections while idle (min / max)": f"{min(subscriptions)} / {max(subscriptions)}" if subscriptions else "not measured",
        "System swap, first / peak / last (MiB)": f"{samples[0]['swap']:.0f} / {max(sample['swap'] for sample in samples):.0f} / {samples[-1]['swap']:.0f}",
        **{f"Runs: {key}": str(value) for key, value in (runs or {}).items() if key not in ("projects", "cycles", "idleTimeout", "problems")},
    }
    for role in sorted({role for sample in samples for role in sample["roles"]}):
        column[f"Processes: {role}, peak / settled"] = f"{max(sample['roles'].get(role, 0) for sample in samples)} / {max((sample['roles'].get(role, 0) for sample in last), default='not measured')}"
    return column, managed_problems(samples, settled, medians, runs)


def managed_summary(counts):
    """The comparison as Markdown, and what missed an acceptance criterion."""
    columns = {count: managed_column(count) for count in counts}
    names = list(dict.fromkeys(name for column, _ in columns.values() for name in column))
    lines = [f"| | {' | '.join(f'{count} project' + 's' * (count > 1) for count in counts)} |", "|---|" + "---|" * len(counts)]
    lines += [f"| {name} | {' | '.join(columns[count][0].get(name, '0 / 0' if name.startswith('Processes') and columns[count][0] else 'none') for count in counts)} |" for name in names]
    return "\n".join(lines) + "\n", [f"{count} projects: {problem}" for count, (_, problems) in columns.items() for problem in problems]


def run(name):
    if name in MANAGED:
        hosted = sys.platform == "darwin" and os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted"
        if not hosted and os.getenv("CONVOY_MEMORY_LOCAL") != "1":
            raise RuntimeError("Runs on a GitHub-hosted Mac. Set CONVOY_MEMORY_LOCAL=1 to run it here in a scratch home")
        counts = [int(value) for value in sys.argv[2].split(",")] if len(sys.argv) > 2 else MANAGED_COUNTS
        stopped = None
        try:
            run_managed(name, counts)
        except BaseException as error:
            stopped = error
            raise
        finally:
            text, problems = managed_summary(counts)
            problems += [f"Stopped: {stopped}"] if stopped else []
            about = REPORTS / "managed-machine.md"
            text = (about.read_text() if about.exists() else "") + "\n" + text + "\n" + ("\n".join(f"- {problem}" for problem in problems) or "No criterion missed. The 100 MB row is a comparison, not a limit.") + "\n"
            (REPORTS / "managed-summary.md").write_text(text)
            print(text)
        if problems:
            raise RuntimeError("; ".join(problems))
        return
    idle, workload, settle = profile(name)
    if sys.platform != "darwin" or os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("Only run Desktop on a GitHub-hosted Mac")
    executable = desktop_executable()
    footprint = footprint_reader()
    baseline = swap_now()
    with tempfile.TemporaryDirectory() as home:
        env = {"HOME": home, "PATH": os.environ["PATH"], "TMPDIR": tempfile.gettempdir(), "LANG": "en_US.UTF-8"}
        check_idle = None
        if name == "configured-idle":
            env["SHELL"] = "/usr/bin/false"
            check_idle = configured_idle(Path(home), web_contents(process_table()))
        with managed(
            [executable], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        ) as desktop:
            measure("idle", idle, baseline, footprint, desktop, check_idle=check_idle)
            if workload:
                command = ["node", "--max-old-space-size=192", "--import", "tsx", SCRIPTS / "desktop-memory-workload.mjs", str(workload)]
                with (REPORTS / "cycles.csv").open("w") as cycles, managed(command, env=env, stdout=cycles) as fixture:
                    measure("workload", workload, baseline, footprint, desktop, fixture)
                measure("settled", settle, baseline, footprint, desktop)


if __name__ == "__main__":
    if sys.argv[1] in MANAGED and os.getenv("CONVOY_MEMORY_LOCAL") == "1":
        REPORTS = managed_root() / "results"  # not in the checkout
    REPORTS.mkdir(exist_ok=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        run(sys.argv[1])
    except BaseException as error:
        (REPORTS / "status.txt").write_text(f"Stopped: {error}\n")
        raise
    result = "Completed offline test."
    if sys.argv[1] == "configured-idle":
        result = "Completed configured idle with two saved profiles, no webview and no agent starts."
    if sys.argv[1] in MANAGED:
        (REPORTS / "status.txt").write_text(f"Completed {sys.argv[1]} against a local backend and a stand-in model API.\n")
        sys.exit()
    (REPORTS / "status.txt").write_text(f"{result} Real connected idle and live runs remain unverified.\n")
