import chalk from "chalk";
import { printOutput, type OutputMode } from "../../../lib/output.js";

interface BatchItem {
  kind: "artifact" | "folder";
  id: string;
}

/** What went through and what stayed, for several IDs. One that stayed makes the command exit 1 (docs/specs/project-artifacts.md#several-at-once). */
export function printBatchResult(outputMode: OutputMode, result: { failed: (BatchItem & { error: string })[] } & ({ moved: BatchItem[] } | { removed: BatchItem[] })): void {
  printOutput(outputMode, result, () => {
    const [verb, done] = "moved" in result ? ["Moved", result.moved] : ["Deleted", result.removed];
    console.log(`${result.failed.length === 0 ? chalk.green("✓") : chalk.yellow("!")} ${verb} ${done.length} of ${done.length + result.failed.length}`);
    for (const item of done) console.log(`  - ${item.id}`);
    if (result.failed.length > 0) console.log("  Failed:");
    for (const item of result.failed) console.log(`  - ${item.id}: ${item.error}`);
    console.log();
  });
  if (result.failed.length > 0) process.exitCode = 1;
}
