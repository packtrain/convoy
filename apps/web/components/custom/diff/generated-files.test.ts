import { expect, test } from "vitest";
import { isGeneratedFile } from "./generated-files";

test.each([
  "pnpm-lock.yaml",
  "apps/web/package-lock.json",
  "Cargo.lock",
  "ios/Podfile.lock",
  "App.xcworkspace/xcshareddata/swiftpm/Package.resolved",
  "go.sum",
  "pylock.dev.toml",
  ".yarn/releases/yarn-4.5.0.cjs",
  "convex/_generated/api.d.ts",
  "src/__generated__/schema.ts",
  "src/routeTree.gen.ts",
  "src/api.generated.ts",
  "lib/models/user.freezed.dart",
  "api/user.pb.go",
  "proto/user_pb2.py",
  "gen/user_pb.d.ts",
  "Forms/MainForm.Designer.cs",
  "api/v1/zz_generated.deepcopy.go",
  "public/vendor/app.min.js",
  "public/app.js.map",
  "drizzle/meta/0004_snapshot.json",
])("%s is generated", (path) => expect(isGeneratedFile(path)).toBe(true));

test.each([
  "package.json",
  "Cargo.toml",
  "go.mod",
  "src/generated-files.ts",
  "src/lock.ts",
  "src/generate/index.ts",
  "src/regen.ts",
  "docs/site.map",
  ".yarn/patches/react.patch",
  "src/__snapshots__/page.test.tsx.snap",
  "db/schema.rb",
  "gradlew",
])("%s is not generated", (path) => expect(isGeneratedFile(path)).toBe(false));
