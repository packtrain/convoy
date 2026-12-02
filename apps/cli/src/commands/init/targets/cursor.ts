import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import chalk from "chalk";
import {
  getCursorMcpConfigPath,
  hasCursorConvoyServer,
  isCursorMcpConfigGitignored,
  readCursorMcpConfig,
  upsertCursorConvoyServer,
  writeCursorMcpConfig,
} from "../config/cursor-mcp.js";
import { copyDirectoryWithOverwrite } from "../io/file-copy.js";
import {
  SKILL_NAME,
  SKILL_RELATIVE_PATH,
  type InitScope,
  type TargetInstallResult,
} from "../types.js";
import type {
  ConfigureMcpInput,
  InitTargetDriver,
  InstallSkillInput,
} from "./driver.js";

/** Project scope shares Codex's `.agents/skills` copy, which cursor-agent also reads. Spec: docs/specs/cli-init-command.md#cursor. */
export function getCursorSkillDestination(scope: InitScope, baseDir: string): string {
  if (scope === "project") {
    return path.join(path.resolve(baseDir), ".agents", "skills", SKILL_NAME);
  }
  return path.join(os.homedir(), ".cursor", "skills", SKILL_NAME);
}

async function configureCursorMcp(input: ConfigureMcpInput): Promise<void> {
  const existing = readCursorMcpConfig(input.baseDir);
  const hadExisting = hasCursorConvoyServer(existing);

  if (hadExisting && !input.force) {
    const overwrite = await input.confirmOverwrite(
      "Existing convoy MCP config found in .cursor/mcp.json. Overwrite?",
    );
    if (!overwrite) {
      input.log.info(chalk.dim("  - Skipped .cursor/mcp.json update"));
      return;
    }
  }

  writeCursorMcpConfig(
    input.baseDir,
    upsertCursorConvoyServer(existing, {
      url: input.mcpUrl,
      headers: { Authorization: `Bearer ${input.apiKey}` },
    }),
  );

  input.log.info(
    chalk.green("  ✓") +
      ` ${hadExisting ? "Updated" : "Created"} ${chalk.cyan(getCursorMcpConfigPath(input.baseDir))}`,
  );

  if (!isCursorMcpConfigGitignored(input.baseDir)) {
    input.log.warn(chalk.yellow("\n  ⚠ .cursor/mcp.json contains API keys. Add it to .gitignore:"));
    input.log.info(chalk.dim("    echo '.cursor/mcp.json' >> .gitignore"));
  }
}

async function installCursorSkill(input: InstallSkillInput): Promise<TargetInstallResult[]> {
  const sourceDir = path.join(input.marketplaceDir, SKILL_RELATIVE_PATH);
  if (!fs.existsSync(sourceDir)) {
    return [
      {
        target: "cursor",
        label: "Cursor",
        status: "failed",
        reason: `Skill source not found at ${sourceDir}`,
      },
    ];
  }

  return [
    await copyDirectoryWithOverwrite({
      target: "cursor",
      label: "Cursor",
      sourceDir,
      destinationDir: getCursorSkillDestination(input.scope, input.baseDir),
      force: input.force,
      confirmOverwrite: input.confirmOverwrite,
      preparedDestinations: input.preparedDestinations,
    }),
  ];
}

export const cursorDriver: InitTargetDriver = {
  id: "cursor",
  label: "Cursor",
  configureMcp: configureCursorMcp,
  installSkill: installCursorSkill,
};
