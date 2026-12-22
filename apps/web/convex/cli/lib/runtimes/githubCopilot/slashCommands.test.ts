import { describe, expect, test } from "vitest";
import { getSlashCommandsFromIncomingChunks } from "../registry";

// Closest test is antigravity/slashCommands.test.ts, which covers the shared reader; this one covers Copilot's hidden list.
describe("Copilot slash commands", () => {
  test("come from Copilot's own command update, without the ones a thread can't run", () => {
    // Names and shapes from Copilot CLI 1.0.129; `hello-ws` is a workspace skill.
    const names = ["compact", "review", "context", "usage", "hello-ws", "Hello-WS", "Logout", "reset-allowed-tools", "memory", "mcp", "skills", "plugin", "index", "model", "autopilot", "plan", "allow-all", "permissions", "cwd", "add-dir", "remove-dir", "sandbox", "share", "remote", "every", "after", "fleet", "escalate"];
    const chunk = {
      type: "session/update",
      data: JSON.stringify({
        sessionId: "s-1",
        update: { sessionUpdate: "available_commands_update", availableCommands: names.map((name) => ({ name, description: `${name} it`, input: { hint: "args" } })) },
      }),
    };
    const result = getSlashCommandsFromIncomingChunks({ cliType: "github-copilot", chunks: [chunk] });
    expect(result?.fromInit).toBe(false);
    expect(result?.commands.map((command) => command.name)).toEqual(["compact", "review", "context", "usage", "hello-ws", "Hello-WS"]);
    expect(result?.commands[0]).toEqual({ name: "compact", description: "compact it", argumentHint: "[args]" });
  });
});
