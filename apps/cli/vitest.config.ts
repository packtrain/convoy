import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    setupFiles: ["src/__tests__/setup.ts"],
    // `vi.stubEnv` never leaks into the next test.
    unstubEnvs: true,
    // Every spawn (git, PowerShell, a runtime) costs 10x more on Windows. Spec: cli-windows.md#test-suite.
    ...(process.platform === "win32" ? { testTimeout: 90_000, hookTimeout: 90_000, expect: { poll: { timeout: 30_000 } } } : {}),
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
    },
  },
});
