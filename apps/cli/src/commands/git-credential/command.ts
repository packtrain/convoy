import { Command } from "commander";
import { api } from "../../convex/_generated/api.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { resolveConfigFromProfile } from "../../lib/config/profile.js";
import { AGENT_CREDENTIAL_PREFIX } from "../../lib/constants.js";
import { normalizeConvexUrl } from "../../lib/url.js";

type Mint = (url: string, apiKey: string, repository: { owner: string; name: string }) => Promise<{ token: string; expiresAt?: number; readOnlyReason?: string } | null>;

const mintForRun: Mint = (url, apiKey, repository) =>
  createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey, timeoutMs: 30_000 }).action(api.integrations.github.credentials.mintForRun, { apiKey, ...repository });

/** The repository in git's `path=` (`credential.useHttpPath`): `owner/name`, with `.git`, a trailing slash or git-lfs's `/info/lfs…`. */
function repositoryOf(path: string): { owner: string; name: string } | null {
  const match = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/|\/info\/lfs(?:\/.*)?)?$/.exec(path);
  return match ? { owner: match[1], name: match[2] } : null;
}

/**
 * Git's credential helper in a team Space: a fresh token for one linked repository on every `get`, printed to git and
 * never stored. Whether it can push is the backend's decision for this run. Spec: docs/specs/cli-team-environments.md#pushing-from-a-space
 */
export async function runGitCredential(operation: string, input: string,
  { config = resolveConfigFromProfile(), mint = mintForRun }: { config?: { convexUrl?: string; apiKey?: string }; mint?: Mint } = {}):
  Promise<{ stdout: string; stderr?: string; exitCode: number }> {
  // `store` and `erase` have nothing to keep: the token is never saved.
  if (operation !== "get") return { stdout: "", exitCode: 0 };
  const fields = new Map(input.split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  // Other hosts keep their own login.
  if (fields.get("protocol") !== "https" || fields.get("host")?.toLowerCase().replace(/:443$/, "") !== "github.com") return { stdout: "", exitCode: 0 };
  const repository = repositoryOf(fields.get("path") ?? "");
  if (!repository) return { stdout: "", stderr: `error: convoy git-credential: github.com/${fields.get("path") ?? ""} names no repository Convoy can get a token for.\n`, exitCode: 1 };
  const { convexUrl, apiKey } = config;
  // Refusals start `error:`, so runGit reports them over git's own prompt failure.
  // Only a Space's run holds the agent credential with its context.
  if (!convexUrl || !apiKey?.startsWith(AGENT_CREDENTIAL_PREFIX) || apiKey === AGENT_CREDENTIAL_PREFIX) {
    return { stdout: "", stderr: "error: convoy git-credential works only inside a team workspace's thread run.\n", exitCode: 1 };
  }
  const issued = await mint(convexUrl, apiKey, repository).catch((error: unknown) => {
    throw new Error(`Convoy couldn't get a GitHub token for ${repository.owner}/${repository.name}: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!issued) {
    return { stdout: "", stderr: `error: Convoy has no GitHub access to ${repository.owner}/${repository.name} for this run: the project doesn't link it in Integrations settings, or the run ended.\n`, exitCode: 1 };
  }
  // A newline would add a field to git's input.
  if (!/^[\x21-\x7e]+$/.test(issued.token)) throw new Error(`Convoy got an unexpected token for ${repository.owner}/${repository.name}.`);
  const expiry = issued.expiresAt ? `password_expiry_utc=${Math.floor(issued.expiresAt / 1000)}\n` : "";
  // Git can't say whether it will push, so a read-only token says why on every command (OS-2688).
  const warning = issued.readOnlyReason ? { stderr: `warning: Convoy's token for ${repository.owner}/${repository.name} is read only. ${issued.readOnlyReason.replace(/\s+/g, " ")}\n` } : {};
  return { stdout: `username=x-access-token\npassword=${issued.token}\n${expiry}`, ...warning, exitCode: 0 };
}

async function readStdin(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

export const gitCredentialCommand = new Command("git-credential")
  .description("Git credential helper for a team workspace's runs")
  .argument("<operation>", "get, store or erase")
  .action(async (operation: string) => {
    try {
      const result = await runGitCredential(operation, await readStdin());
      process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      process.exitCode = result.exitCode;
    } catch (error) {
      process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  });
