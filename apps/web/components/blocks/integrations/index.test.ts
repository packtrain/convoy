import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Server pages import this barrel, so a hook module it re-exports without "use client" breaks the build.
const dir = __dirname;
const barrel = readFileSync(join(dir, "index.ts"), "utf8");
const modules = [...barrel.matchAll(/from "(\.\/[^"]+)"/g)].map((match) => match[1]);
const usesHooks = (source: string) =>
  /import\s*\{[^}]*\buse[A-Z]\w*[^}]*\}\s*from\s*"react"/.test(source) || /from\s*"convex\/react"/.test(source);

describe("integrations barrel", () => {
  test.each(modules)("%s is a client module if it uses hooks", (module) => {
    const file = [".ts", ".tsx"].map((ext) => join(dir, module + ext)).find(existsSync);
    expect(file).toBeDefined();
    const source = readFileSync(file!, "utf8");
    if (usesHooks(source)) expect(source.trimStart().startsWith('"use client"')).toBe(true);
  });
});
