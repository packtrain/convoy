import { describe, expect, test } from "vitest";
import { buildSetupThreadPrompt } from "./first-thread";

// Spec: docs/specs/onboarding.md#first-thread
describe("buildSetupThreadPrompt", () => {
  test("leads with the goal and puts the convoy CLI steps at the bottom", () => {
    const prompt = buildSetupThreadPrompt({ projectId: "proj1", projectName: "Windows", goal: "  Ship a habit tracker  " });
    expect(prompt.startsWith('Create three tasks in the Convoy project "Windows" for this goal:\nShip a habit tracker\n\n')).toBe(true);
    expect(prompt).toContain("don't create, edit or delete any files.");
    expect(prompt).toContain("`convoy tasks list --project proj1`");
    expect(prompt).toContain('`convoy tasks create --project proj1 --name "<task name>"`');
    expect(prompt.trimEnd().endsWith("Reply with the ref and name of each task you created.")).toBe(true);
  });
});
