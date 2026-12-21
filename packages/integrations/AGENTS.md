# Portable connectors

Read the [recipe](../../docs/agents/connectors.md) and
[ownership decision](../../docs/adr/0023-portable-connectors.md).
Use relative imports inside this package, such as `./index.ts`. Never import
`@/convex/schema`, `convex/values` or another workspace, even for types.
Hosts import `@convoy/integrations`, never `@convoy/integrations/internal`.

From the repo root run `node apps/web/scripts/connectorImports.mjs`,
`apps/web/node_modules/.bin/tsc -p packages/integrations` and
`pnpm --filter @convoy/integrations test`.
