import { readFile } from "node:fs/promises";
import chalk from "chalk";
import { Command, Option } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { countUnpushedCommits, getCurrentBranch, getGitRemoteUrl } from "../../lib/git/index.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { githubRepositoryOf, parseRemoteHostname } from "../../lib/pull-requests.js";

type CreatePrOptions = OutputOptions & { title: string; body?: string; bodyFile?: string; base?: string; draft?: boolean };

/** Spec: docs/specs/github-integration.md → Creating a PR from Convoy. */
export const createPullRequestCommand = addGlobalOptions(
  addOutputOptions(
    new Command("create-pr")
      .description("Open a GitHub pull request from the current branch as your Linked GitHub account, and attach it to the thread")
      .argument("<threadId>", "Thread ID")
      .requiredOption("--title <text>", "Pull request title")
      .option("--body <text>", "Pull request description")
      .addOption(new Option("--body-file <path>", "Read the description from a file").conflicts("body"))
      .option("--base <branch>", "Branch to merge into (default: the repository's default branch)")
      .option("--draft", "Open it as a draft")
  )
).action(async (threadId: string, options: CreatePrOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const cwd = process.cwd();
    const head = await getCurrentBranch(cwd);
    if (!head) throw new Error("Check out the branch to open the pull request from: HEAD is detached, or this isn't a Git repository.");
    const [remote, pushRemote] = await Promise.all([getGitRemoteUrl(cwd), getGitRemoteUrl(cwd, { push: true })]);
    const repository = remote ? githubRepositoryOf(remote) : null;
    if (!repository) {
      // Only the host: a remote URL can hold a token.
      const host = remote ? parseRemoteHostname(remote) : null;
      throw new Error(`origin must be a github.com repository${remote ? `; this checkout's is on ${host ?? "a host Convoy can't read"}` : ", and this checkout has none"}.`);
    }
    // `git push` uses the push URL; the PR's head must be the branch it pushed.
    if (!pushRemote) throw new Error("Convoy can't read where origin pushes. Check it with: git remote get-url --push origin");
    const pushed = githubRepositoryOf(pushRemote);
    if (`${pushed?.owner}/${pushed?.name}`.toLowerCase() !== `${repository.owner}/${repository.name}`.toLowerCase()) {
      throw new Error(`origin pushes to another repository than ${repository.owner}/${repository.name}, where the pull request opens. Point its push URL there: git remote set-url --push origin <url>`);
    }
    // The head is the branch of the same name on GitHub, never what it tracks: a Space's branch tracks its base.
    const ahead = await countUnpushedCommits(cwd, head);
    if (ahead) console.error(chalk.yellow(`Warning: ${ahead} local commit${ahead === 1 ? " isn't" : "s aren't"} pushed, so the pull request won't have them until you push.`));
    const body = options.bodyFile === undefined ? options.body : await readFile(options.bodyFile, "utf8");
    const result = await client.action(api.integrations.github.pullRequestCreation.create, {
      threadId: parseId<"cliThreads">(threadId, "threadId"),
      ...repository,
      head,
      title: options.title,
      ...(body !== undefined ? { body } : {}),
      ...(options.base !== undefined ? { base: options.base } : {}),
      ...(options.draft ? { draft: true } : {}),
    });
    printOutput(resolveOutputMode(options), result, () => {
      console.log(chalk.green("✓") + ` Opened ${result.pullRequest}${result.draft ? " as a draft" : ""}: ${head} into ${result.base}`);
      console.log(`  Link it in messages as [${options.title}](${result.url} "state=${result.draft ? "draft" : "open"}")`);
      if (result.watchable) console.log(`  Watch it with: convoy threads watch-pr ${threadId}`);
      else if (!result.attached) console.log(`  It isn't attached to the thread: the thread has another pull request, or the attach failed. ${chalk.dim(result.githubUrl)}`);
      console.log();
    });
  });
});
