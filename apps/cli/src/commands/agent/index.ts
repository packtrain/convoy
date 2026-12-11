import { Command } from "commander";
import { buildAgentFilesCommand } from "../project-agents/files.js";

/** Commands for the agent a thread runs as; the target comes from CONVOY_THREAD_CONTEXT. */
export const agentCommand = new Command("agent").description("Commands for the agent this thread runs as").addCommand(buildAgentFilesCommand(false));
