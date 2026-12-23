// What a fake ssh script in ssh.test.ts builds on. In Node, so the client side also runs on Windows, which can't run a script by name.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

const { FAKE_SSH_DIRECTORY: directory, FAKE_SSH_HOME: home, FAKE_SSH_SERVICE: service } = process.env;
const args = process.argv.slice(2), unquote = text => text.replaceAll("'\\''", "'");
/** The remote command, as sshd gives it to the account's shell. */
export const last = args.at(-1);
// What that shell hands the login shell after -lc.
const script = unquote(last.slice('exec "$SHELL" -lc '.length + 1, -1));
writeFileSync(join(directory, "args"), [...args, script].join("\n"));

export const say = text => process.stdout.write(`${text}\n`);
export const fail = (text, code = 255) => process.stderr.write(`${text}\n`, () => process.exit(code));
/** Saves stdin as `name` in the test's folder. */
export const input = name => writeFileSync(join(directory, name), readFileSync(0));

/** Runs the remote command as sshd does. Windows has no sh to play the Linux target: there its words are decoded and the few commands the tests send are answered here. */
export function remote(env = {}) {
  if (process.platform !== "win32") {
    return spawn("/bin/sh", ["-c", last], { stdio: "inherit", env: { ...process.env, HOME: home, SHELL: join(directory, "login-shell"), ...env } }).on("close", code => process.exit(code ?? 1));
  }
  if (script.startsWith("echo ")) say("convoy-bridge-ready-1");
  const [command, ...words] = script.slice(script.indexOf("exec '") + 6, -1).split("' '").map(unquote);
  if (!existsSync(command)) return fail("not found", 127);
  if (words[0] === "--version") return say("1.2.3");
  if (words[1] === "logs") return process.stdout.write(readFileSync(join(home, ".convoy/service/operations.ndjson")));
  if (words.join(" ") !== "service bridge") return fail(`unexpected ${words.join(" ")}`, 2);
  if (!service) return fail("Service unavailable.", 1);
  const pipe = connect(service);
  process.stdin.pipe(pipe).pipe(process.stdout);
  pipe.on("close", () => process.exit(0));
}
