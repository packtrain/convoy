import { spawn } from "node:child_process";
import { Duplex, finished } from "node:stream";
import { RemoteServiceUnavailableError, ServiceReplyLostError, ServiceTransportError } from "../service/errors.js";
import { isTailnet } from "./resolution.js";
import type { Remote } from "./validators.js";

const MARKER = "convoy-bridge-ready-1";
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
// Documented install paths tried when convoy is not on the non-interactive SSH PATH. Spec: docs/specs/cli-remote.md#targets
const INSTALL_PATHS = ["/opt/convoy/node_modules/.bin/convoy", "/usr/local/bin/convoy"];
// ssh errors that mean the host was never reached, unlike a host-key or auth failure.
const UNREACHABLE = /timed out|no route to host|network is unreachable|could not resolve hostname/i;
// A wrong address or port, or a machine that is off; the login was never tried.
const NOT_CONNECTED = new RegExp(`${UNREACHABLE.source}|connection refused`, "i");
// Windows' ssh.exe hangs on Node's default pipes; elsewhere this is the same. Spec: docs/specs/cli-windows.md#linux-ssh-targets
const PIPES: ["overlapped", "overlapped", "overlapped"] = ["overlapped", "overlapped", "overlapped"];
class CliNotFoundError extends ServiceTransportError {}

/**
 * Uses the account's SSH config and known_hosts; never prompts or forwards agents, X11 or ports.
 * Runs through the remote login shell so its profile's PATH reaches a shared service. Spec: docs/specs/cli-shared-environments.md#execution
 */
export function sshArgs(remote: Remote, args: string[], options: { tty?: boolean; marker?: boolean; quiet?: boolean } = {}) {
  const command = [...(remote.container ? ["docker", "exec", "-i", ...(options.tty ? ["-t"] : []), remote.container] : []), remote.command ?? "convoy", ...args];
  return [options.tty ? "-t" : "-T", "-o", "BatchMode=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes",
    "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
    ...(options.quiet ? ["-o", "LogLevel=ERROR"] : []),
    // Windows' OpenSSH can't share a connection. Spec: docs/specs/cli-windows.md#linux-ssh-targets
    ...(process.platform === "win32" ? ["-o", "ControlMaster=no", "-o", "ControlPath=none"] : []), "--", remote.host,
    `exec "$SHELL" -lc ${quote(`${options.marker ? `echo ${MARKER}; ` : ""}exec ${command.map(quote).join(" ")}`)}`];
}

/** Windows' ssh.exe ends a dropped connection with -1, read back unsigned, where others exit 255. */
const exitStatus = (code: number | null) => code === 0xffffffff ? 255 : code;

function failure(remote: Remote, code: number | null, stderr: string) {
  // eslint-disable-next-line no-control-regex -- strip terminal control bytes from remote stderr
  const detail = stderr.replace(/[\0-\x1f\x7f]+/g, " ").trim().slice(-512)
    // The host is named already; Windows' ssh may not know it here.
    .replace(/banner exchange: |Connection to UNKNOWN port -1: |ssh: connect to host \S+ port \d+: /g, "");
  if (code === 255) {
    const hint = isTailnet(remote.host) && UNREACHABLE.test(detail) ? ` ${remote.host} is a Tailscale address. Tailscale may be off or logged out on this machine or the target.` : "";
    return new ServiceTransportError(`SSH to ${remote.host} failed: ${(detail || "connection error").replace(/\.?$/, ".")} ${NOT_CONNECTED.test(detail) ? "Check that the machine is on and that its address and SSH port are right." : `Check that ssh ${remote.host} works without prompts.`}${hint}`);
  }
  if (code === 127) return new CliNotFoundError(`Convoy CLI not found on ${remote.name}${remote.container ? ` in container ${remote.container}` : ""}. Install a compatible CLI there or set its absolute path with --command.`);
  if (detail.includes("Service unavailable.")) return new RemoteServiceUnavailableError(`Service unavailable. Start it with convoy service start -b --remote ${remote.name}.`);
  return new ServiceTransportError(`Remote ${remote.name}: ${detail || `bridge exited with status ${code ?? "unknown"}.`}`);
}

const readFailure = (remote: Remote, error: Error) => new ServiceTransportError(`SSH to ${remote.host} failed: ${error.message}.`);

/** Protocol stream to the remote service. Shell startup output before the marker is discarded. */
export function sshBridge(remote: Remote): Duplex {
  const child = spawn("ssh", sshArgs(remote, ["service", "bridge"], { marker: true }), { stdio: PIPES });
  let preamble: Buffer | undefined = Buffer.alloc(0), stderr = "";
  const stream = new Duplex({
    read() { child.stdout.resume(); },
    // A broken pipe means ssh exited; its status, not EPIPE, explains why.
    write(chunk, encoding, callback) { child.stdin.write(chunk, encoding, () => callback()); },
    final(callback) { child.stdin.end(() => callback()); },
    destroy(error, callback) { child.stdout.destroy(); child.stdin.destroy(); child.kill("SIGTERM"); callback(error); },
  });
  child.stdout.on("data", (chunk: Buffer) => {
    if (preamble) {
      preamble = Buffer.concat([preamble, chunk]);
      const index = preamble.indexOf(MARKER + "\n");
      if (index < 0) { if (preamble.length > 65_536) stream.destroy(new ServiceTransportError(`Remote ${remote.name} shell startup output exceeded 64 KiB. Keep non-interactive shell startup files quiet.`)); return; }
      chunk = preamble.subarray(index + MARKER.length + 1); preamble = undefined;
    }
    if (chunk.length && !stream.push(chunk)) child.stdout.pause();
  });
  child.stdout.on("end", () => stream.push(null));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
  for (const output of [child.stdout, child.stderr]) output.on("error", error => stream.destroy(readFailure(remote, error)));
  child.stdin.on("error", () => {});
  child.once("error", () => stream.destroy(new ServiceTransportError("Cannot run ssh. Install an OpenSSH client on this host.")));
  child.once("close", code => { if (!stream.destroyed) stream.destroy(code ? failure(remote, exitStatus(code), stderr) : undefined); });
  return stream;
}

/** Runs one CLI command without a terminal; resolves its stdout after the marker. */
export function sshRun(remote: Remote, args: string[], timeout = 30_000, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", sshArgs(remote, args, { marker: true }), { stdio: PIPES });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    let stdout = "", stderr = "", received = 0, ended: Error | undefined;
    const end = (reason: Error) => { ended ??= reason; child.kill("SIGKILL"); };
    const timer = setTimeout(() => end(new ServiceReplyLostError(`Remote ${remote.name} did not answer within ${Math.round(timeout / 1000)} seconds.`)), timeout);
    // setEncoding keeps a character split across two reads whole.
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      received += Buffer.byteLength(chunk);
      if (received > 1024 * 1024) end(new ServiceTransportError(`Remote ${remote.name} sent more than Convoy reads at once.`));
      else stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
    for (const output of [child.stdout, child.stderr]) output.on("error", error => end(readFailure(remote, error)));
    child.once("error", () => reject(new ServiceTransportError("Cannot run ssh. Install an OpenSSH client on this host.")));
    child.once("close", code => {
      clearTimeout(timer);
      const start = stdout.indexOf(MARKER + "\n");
      if (!ended && code === 0 && start >= 0) { resolve(stdout.slice(start + MARKER.length + 1).trim()); return; }
      const error = ended ?? (code === 0 ? new ServiceTransportError(`Remote ${remote.name} returned no output.`) : failure(remote, exitStatus(code), stderr));
      // Once the command had begun, only its own exit status says what it did.
      reject(start >= 0 && (ended || code === null || exitStatus(code) === 255) ? new ServiceReplyLostError(error.message) : error);
    });
  });
}

/** The remote CLI version; without --command, also the install path that answered. */
export async function remoteVersion(remote: Remote, timeout = 30_000, paths = INSTALL_PATHS): Promise<{ version: string; command?: string }> {
  const parse = (output: string) => {
    const version = output.split("\n").at(-1)?.trim() ?? "";
    if (!/^\d+\.\d+\.\d+/.test(version)) throw new ServiceTransportError(`Remote ${remote.name} did not report a Convoy version.`);
    return version;
  };
  try { return { version: parse(await sshRun(remote, ["--version"], timeout)) }; }
  catch (error) { if (remote.command || !(error instanceof CliNotFoundError)) throw error; }
  // One call tries each path and prints the first that answers before its version.
  const script = 'for c; do v=$("$c" --version 2>/dev/null) && { printf "%s\\n%s\\n" "$c" "$v"; exit 0; }; done; exit 127';
  const output = await sshRun({ ...remote, command: "/bin/sh" }, ["-c", script, "sh", ...paths], timeout);
  return { version: parse(output), command: output.split("\n")[0] };
}

/** Runs one CLI command on the remote with this terminal attached; resolves its exit status. `quiet` drops ssh's "Connection closed" line. */
export function sshForward(remote: Remote, args: string[], signal?: AbortSignal, quiet = false): Promise<number> {
  const { stdin, stdout, stderr } = process, tty = Boolean(stdin.isTTY && stdout.isTTY);
  // Windows: a pipe this process was given may be the kind ssh.exe hangs on, so it is relayed.
  const handle = (terminal: boolean) => process.platform === "win32" && !terminal ? "overlapped" : "inherit";
  const child = spawn("ssh", sshArgs(remote, args, { tty, quiet }), { stdio: [handle(stdin.isTTY), handle(stdout.isTTY), handle(stderr.isTTY)], signal });
  let broken = false;
  // A reader that closed early (`| head`) ends ssh, as a broken pipe does where ssh holds it. So does any other relay that fails.
  const stop = () => { broken = true; child.stdout?.destroy(); child.stderr?.destroy(); child.kill(); };
  const watches: (() => void)[] = [];
  if (child.stdin) {
    // ssh closing its input isn't a failure: its own exit status follows.
    child.stdin.on("error", (error: NodeJS.ErrnoException) => { if (child.exitCode === null && error.code !== "EPIPE" && error.code !== "EOF") stop(); });
    stdin.pipe(child.stdin);
    watches.push(finished(stdin, { writable: false }, error => { if (error) stop(); }));
  }
  for (const [from, to] of [[child.stdout, stdout], [child.stderr, stderr]] as const) {
    if (!from) continue;
    from.on("error", stop).pipe(to, { end: false });
    // `from` may also close without an error before its end.
    watches.push(finished(to, { readable: false }, stop), finished(from, { writable: false }, error => { if (error) stop(); }));
  }
  return new Promise((resolve, reject) => {
    // An input that stays open must not keep the command running.
    const release = () => {
      for (const unwatch of watches) unwatch();
      if (child.stdin) { stdin.unpipe(child.stdin); stdin.pause(); }
    };
    child.once("error", error => { release(); reject(error.name === "AbortError" ? error : new ServiceTransportError("Cannot run ssh. Install an OpenSSH client on this host.")); });
    child.once("close", code => {
      release();
      if (code === 127) console.error(failure(remote, code, "").message);
      resolve(broken ? 1 : exitStatus(code) ?? 1);
    });
  });
}
