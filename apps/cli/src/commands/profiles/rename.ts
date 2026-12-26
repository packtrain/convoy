import chalk from "chalk";
import { Command } from "commander";
import { addGlobalOptions } from "../../cli.js";
import { api } from "../../convex/_generated/api.js";
import { parseId } from "../../lib/id.js";
import { runOneShotCommand } from "../../lib/one-shot-command.js";
import { addOutputOptions, printOutput, resolveOutputMode, type OutputOptions } from "../../lib/output.js";
import { parseOptionalNonEmptyString } from "../../lib/parsers.js";

export const renameCliProfileCommand = addGlobalOptions(
  addOutputOptions(
    new Command("rename")
      .description("Rename one of the caller's CLI profiles")
      .argument("<profileId>", "CLI profile ID (from profiles list)")
      .argument("<name>", "New name")
  )
).action(async (profile: string, rawName: string, options: OutputOptions, cmd: Command) => {
  await runOneShotCommand(cmd, async ({ client }) => {
    const outputMode = resolveOutputMode(options);
    const profileId = parseId<"cliProfiles">(profile, "Profile ID");
    const name = parseOptionalNonEmptyString(rawName, "Name")!;

    await client.mutation(api.cli.profiles.rename, { profileId, name });

    printOutput(outputMode, { profileId, name }, (value) => {
      console.log(chalk.green(`✓ Renamed profile to ${value.name}`));
    });
  });
});
