export type ProviderId =
  | "claude"
  | "codex"
  | "opencode"
  | "amp"
  | "cursor"
  | "droid"
  | "factory"
  | "coderabbit"
  | "gemini"
  | "antigravity"
  | "copilot"
  | "generic";

export interface ResolvedExecutable {
  command: string;
  /** Fixed argv before the caller's own, e.g. the script an npm shim runs with Node on Windows. */
  args: string[];
  source: "configured" | "bundled" | "path";
}

/** What to spawn, without the resolution source. */
export type Spawnable = Pick<ResolvedExecutable, "command" | "args">;

export interface ProviderConfig {
  executablePath?: string;
  bundledBinaryPath?: string;
  commandCandidates?: string[];
}
