import { access, readFile } from "fs/promises";
import path from "path";
import { constants as fsConstants } from "fs";

import { DEFAULT_PROVIDER_COMMANDS } from "../constants.js";
import type { ProviderConfig, ProviderId, ResolvedExecutable, Spawnable } from "../types.js";


async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// npm's cmd-shim, as npm 11 writes it for a Node bin and for a native one. Spec: docs/specs/cli-windows.md#runtime-executables
const NPM_SHIM_HEAD = ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0"];
const npmNodeShim = (script: string) => [...NPM_SHIM_HEAD,
  'IF EXIST "%dp0%\\node.exe" (', 'SET "_prog=%dp0%\\node.exe"', ") ELSE (", 'SET "_prog=node"', "SET PATHEXT=%PATHEXT:;.JS;=;%", ")",
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\${script}" %*`];
const npmNativeShim = (exe: string) => [...NPM_SHIM_HEAD, `"%dp0%\\${exe}" %*`];
const TARGET = "<target>";
const normalize = (lines: string[]) => lines.map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean).join("\n");

/** What an npm `.cmd` shim runs, read as text and never evaluated; null unless the file is npm's whole template. */
async function readNpmShim(shim: string): Promise<Spawnable | null> {
  const raw = await readFile(shim, "utf8");
  // The target is read verbatim; only the template around it is normalized.
  const target = /"%dp0%\\([^"%]+)"\s+%\*\s*$/.exec(raw)?.[1];
  if (!target) return null;
  const text = normalize(raw.replace(`"%dp0%\\${target}"`, `"%dp0%\\${TARGET}"`).split(/\r?\n/));
  const dir = path.dirname(shim);
  const file = path.join(dir, ...target.split("\\"));
  if (!await isExecutable(file)) return null;
  if (text === normalize(npmNativeShim(TARGET)) && /\.exe$/i.test(target)) return { command: file, args: [] };
  if (text !== normalize(npmNodeShim(TARGET))) return null;
  // The shim prefers a node.exe beside it, else PATH's; the bridge's own Node stands in for PATH's.
  const bundledNode = path.join(dir, "node.exe");
  return { command: await isExecutable(bundledNode) ? bundledNode : process.execPath, args: [file] };
}

const warned = new Set<string>();

/** Detection reports any error as "not installed", so a refusal is also printed, once per file. */
function refusal(file: string, message: string): Error {
  if (!warned.has(file)) {
    warned.add(file);
    console.warn(message);
  }
  return new Error(message);
}

/** `file` as a command plus fixed argv prefix, run without a shell; null when it can't run that way. Throws on an unknown Windows wrapper. */
async function toSpawnable(file: string): Promise<Spawnable | null> {
  // Absolute, so a relative override or PATH entry never resolves against a thread's folder.
  file = path.resolve(file);
  if (!await isExecutable(file)) return null;
  if (process.platform !== "win32") return { command: file, args: [] };
  const extension = path.extname(file).toLowerCase();
  if (extension === ".exe" || extension === ".com") return { command: file, args: [] };
  // Extensionless shell scripts, .ps1 and .js need an interpreter Convoy doesn't pick.
  if (extension !== ".cmd" && extension !== ".bat") return null;
  const shim = await readNpmShim(file);
  if (shim) return shim;
  throw refusal(file, `${file} is not an npm command shim, and Convoy runs no batch file through a shell. Reinstall the tool with npm, or set its executable override to the native .exe it wraps.`);
}

/** `command` on PATH as something to spawn. A Windows wrapper it can't run is skipped; if nothing else matches, its error is thrown. */
export async function findCommand(command: string): Promise<Spawnable | null> {
  let refused: unknown;
  for (const candidate of pathCandidates(command)) {
    try {
      const found = await toSpawnable(candidate);
      if (found) return found;
    } catch (error) {
      refused ??= error;
    }
  }
  if (refused) throw refused;
  return null;
}

function pathCandidates(command: string): string[] {
  const windows = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(windows ? ";" : ":").filter(Boolean);
  const exts = windows ? [".exe", ".com", ".cmd", ".bat"] : [""];
  return dirs.flatMap((dir) => exts.map((ext) => path.resolve(dir, `${command}${ext}`)));
}

export async function resolveExecutable(
  providerId: ProviderId,
  config?: ProviderConfig
): Promise<ResolvedExecutable> {
  const configured = config?.executablePath && await toSpawnable(config.executablePath);
  if (configured) return { ...configured, source: "configured" };
  if (config?.executablePath && process.platform === "win32" && await isExecutable(path.resolve(config.executablePath))) {
    throw refusal(path.resolve(config.executablePath), `The executable override ${config.executablePath} can't run without a shell on Windows. Point it at the native .exe, or at npm's .cmd shim.`);
  }

  const bundled = config?.bundledBinaryPath && await toSpawnable(config.bundledBinaryPath);
  if (bundled) return { ...bundled, source: "bundled" };

  const candidates = config?.commandCandidates ?? DEFAULT_PROVIDER_COMMANDS[providerId] ?? [];
  let refused: unknown;
  for (const candidate of candidates) {
    const found = await findCommand(candidate).catch((error: unknown) => { refused ??= error; return null; });
    if (found) return { ...found, source: "path" };
  }

  throw refused ?? new Error(`Unable to resolve executable for provider ${providerId}`);
}
