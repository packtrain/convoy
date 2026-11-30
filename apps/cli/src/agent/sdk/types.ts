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
  | "generic";

export interface ResolvedExecutable {
  command: string;
  source: "configured" | "bundled" | "path";
}

export interface ProviderConfig {
  executablePath?: string;
  bundledBinaryPath?: string;
  commandCandidates?: string[];
}
