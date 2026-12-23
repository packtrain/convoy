import { v } from "convex/values";
import { query } from "../_generated/server";

function nonEmpty(value: string | undefined): string | null {
  return value && value.trim().length > 0 ? value : null;
}

export const get = query({
  args: {},
  returns: v.object({
    desktopSetup: v.optional(v.boolean()),
    buildId: v.string(),
    buildTime: v.union(v.string(), v.null()),
    gitRef: v.union(v.string(), v.null()),
    vercelEnvironment: v.union(v.string(), v.null()),
    /** `CONVOY_UPGRADE_STOP`; the web app compares it with its own manifest (docs/specs/automatic-migrations.md#the-web-app). */
    upgradeStop: v.optional(v.string()),
  }),
  handler: async () => {
    // Trimmed like the deploy gate reads it, so a padded known stop never looks newer.
    const upgradeStop = process.env.CONVOY_UPGRADE_STOP?.trim();
    return {
      ...(upgradeStop ? { upgradeStop } : {}),
      desktopSetup: true,
      buildId:
        process.env.CONVOY_BACKEND_BUILD_ID ??
        process.env.VERCEL_GIT_COMMIT_SHA ??
        "development",
      buildTime: nonEmpty(process.env.CONVOY_BACKEND_BUILD_TIME),
      gitRef: nonEmpty(
        process.env.CONVOY_BACKEND_GIT_REF ??
          process.env.VERCEL_GIT_COMMIT_REF
      ),
      vercelEnvironment: nonEmpty(
        process.env.CONVOY_BACKEND_VERCEL_ENV ?? process.env.VERCEL_ENV
      ),
    };
  },
});

/** Origin of this deployment's HTTP actions (`/api/agent/*`, `/api/mcp`); see docs/specs/mcp-server.md#endpoint. */
export const siteUrl = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async () => nonEmpty(process.env.CONVEX_SITE_URL),
});
