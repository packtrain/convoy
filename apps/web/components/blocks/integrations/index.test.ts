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
    // A feature folder: check the modules its index re-exports.
    const entry = join(dir, module, "index.ts");
    const files = file ? [file] : [...readFileSync(entry, "utf8").matchAll(/from "(\.\/[^"]+)"/g)].map((match) => join(dir, module, `${match[1]}.tsx`));
    expect(files.length).toBeGreaterThan(0);
    for (const path of files) {
      const source = readFileSync(path, "utf8");
      if (usesHooks(source)) expect(source.trimStart().startsWith('"use client"')).toBe(true);
    }
  });
});
