// Which changed files a tool writes, by path alone (docs/specs/cli-thread-run-diffs.md → Generated files).
// The names started from T3 Code's `changedFileKind.ts`.

const LOCKFILES = new Set([
  ".pnp.cjs",
  ".pnp.loader.mjs",
  ".terraform.lock.hcl",
  "buf.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "cartfile.resolved",
  "chart.lock",
  "composer.lock",
  "conan.lock",
  "deno.lock",
  "flake.lock",
  "gemfile.lock",
  "gems.locked",
  "go.sum",
  "go.work.sum",
  "gradle.lockfile",
  "mise.lock",
  "mix.lock",
  "module.bazel.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "package.resolved",
  "packages.lock.json",
  "paket.lock",
  "pdm.lock",
  "pipfile.lock",
  "pixi.lock",
  "pnpm-lock.yaml",
  "podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "rebar.lock",
  "renv.lock",
  "symfony.lock",
  "uv.lock",
  "yarn.lock",
]);

const GENERATED_PATHS = [
  /(^|\/)(__generated__|_generated|generated)\//i,
  /(^|\/)pylock\.[^/]+\.toml$|(^|\/)pylock\.toml$/,
  /(^|\/)\.yarn\/(releases|plugins)\/.+\.[cm]?js$/,
  /(^|\/)(next-env|worker-configuration)\.d\.ts$/,
  // Code generators' own suffixes: `api.generated.ts`, `routeTree.gen.ts`, `MainForm.Designer.cs`.
  /\.(generated|gen)\.(d\.)?[^/.]+$/i,
  /(^|\/)zz_generated\.[^/]+$|_generated\.(go|h|rs|swift|dart)$|_(templ|easyjson)\.go$|\.sql\.go$/,
  /\.(g|freezed)\.dart$|\.designer\.(cs|vb)$|\.g(\.i)?\.cs$/i,
  // Protobuf and gRPC output.
  /\.pb\.((gw|validate)\.)?go$|\.connect\.go$|\.(pb|grpc)\.swift$|\.pb(grpc|enum|json|server)?\.dart$/,
  /_pb2(_grpc)?\.pyi?$|_pb\.(js|ts|d\.ts|rb)$|\.pb\.(cc|h)$/,
  // Build output that gets committed.
  /\.min\.([cm]?js|css)$|\.([cm]?js|css|d\.[cm]?ts)\.map$|\.tsbuildinfo$/,
  // The schema state Drizzle Kit and Entity Framework write beside each migration.
  /(^|\/)meta\/(\d{4,}_snapshot|_journal)\.json$|ContextModelSnapshot\.cs$/,
];

// A reviewer should read these, so they stay open in a generated folder too.
const REVIEWED_PATHS = /(^|\/)__snapshots__\/|\.snap$|(^|\/)db\/schema\.rb$|(^|\/)(gradlew|mvnw)(\.bat|\.cmd)?$/;

export function isGeneratedFile(path: string): boolean {
  if (REVIEWED_PATHS.test(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return LOCKFILES.has(name) || GENERATED_PATHS.some((pattern) => pattern.test(path));
}
