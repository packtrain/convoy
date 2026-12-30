import { Option, type Command } from "commander";

export function normalizeCommandArgv(argv: string[]): string[] {
  if (argv.length >= 3 && argv[2] === "--") {
    return [argv[0], argv[1], ...argv.slice(3)];
  }

  return argv;
}

/** Subcommand names from the root down, e.g. ["service", "logs"]. */
export function commandPath(command: Command): string[] {
  const names: string[] = [];
  for (let current: Command | null = command; current?.parent; current = current.parent) names.unshift(current.name());
  return names;
}

/** `--workspace`, the app's name for a project: it stores into `project`, so it and `--project` are one option. */
export function workspaceOption(flags: "--workspace <id>" | "--workspace [id]" = "--workspace <id>"): Option {
  const option = new Option(flags, "Same as --project");
  option.attributeName = () => "project";
  return option;
}
