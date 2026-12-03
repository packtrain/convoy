import type { Id } from "../../../convex/_generated/dataModel.js";
import { api } from "../../../convex/_generated/api.js";
import type { ConvoyClient } from "../../../lib/config/index.js";
import { printOutput, resolveOutputMode, type OutputOptions } from "../../../lib/output.js";
import { formatNextSlot, formatRecurrence } from "../formatters.js";

/** Re-reads the Recurrence after a write and prints it, or `null` in JSON once removed. */
export async function printRecurrence(client: ConvoyClient, taskId: Id<"tasks">, options: OutputOptions, headline: string) {
  const recurrence = await client.query(api.tasks.recurrences.core.get, { taskId });
  printOutput(resolveOutputMode(options), { taskId, recurrence }, (value) => {
    console.log(headline);
    if (value.recurrence) {
      console.log(`  Repeat: ${formatRecurrence(value.recurrence)}`);
      console.log(`  Next: ${formatNextSlot(value.recurrence)}`);
    }
  });
}
