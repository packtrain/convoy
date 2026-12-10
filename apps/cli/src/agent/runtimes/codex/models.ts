export type CodexModelSlot = string;

export function isCodexModelSlot(value: unknown): value is CodexModelSlot {
  return typeof value === "string" && value.trim().length > 0;
}

/** AWS run IDs: Mantle model IDs (`openai.*`), Bedrock Runtime inference profiles (`global.openai.*`). */
export function isCodexProviderModel(provider: "mantle" | "bedrock", model: string): boolean {
  return provider === "mantle" ? model.startsWith("openai.") : /^[a-z]+\.openai\./.test(model);
}

/** The key a `gpt-6-sol@work-mantle` value names, if any (OS-2845). */
export function codexModelKey(value: string | undefined): string | undefined {
  const at = value?.indexOf("@") ?? -1;
  return at === -1 ? undefined : value!.slice(at + 1);
}
