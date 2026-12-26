import { defineApp } from "convex/server";
import { v } from "convex/values";
import auth from "@convex-dev/auth/convex.config.js";
import authEmail from "@convex-dev/auth/components/email/convex.config.js";
import authGoogle from "@convex-dev/auth/components/google/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import migrations from "@convex-dev/migrations/convex.config.js";
import presence from "@convex-dev/presence/convex.config.js";
import prosemirrorSync from "@convex-dev/prosemirror-sync/convex.config.js";
import resend from "@convex-dev/resend/convex.config.js";

const app = defineApp({
  // GitHub App credentials (docs/specs/github-integration.md#deployment-configuration).
  // All optional: deployments without them show the integration as unavailable.
  env: {
    CONNECTOR_KEYS: v.optional(v.string()),
    CONNECTOR_ENV: v.optional(v.string()),
    REFERENCE_CONNECTOR_URL: v.optional(v.string()),
    // `live` or `fixture`; unset, no gateway call leaves (docs/specs/connectors.md#price-and-data-handling).
    COMPOSIO_MODE: v.optional(v.string()),
    GITHUB_APP_ID: v.optional(v.string()),
    GITHUB_APP_SLUG: v.optional(v.string()),
    GITHUB_APP_PRIVATE_KEY: v.optional(v.string()),
    GITHUB_APP_CLIENT_ID: v.optional(v.string()),
    GITHUB_APP_CLIENT_SECRET: v.optional(v.string()),
    GITHUB_APP_WEBHOOK_SECRET: v.optional(v.string()),
    // The App bot's GitHub user id, for commit authorship in team Spaces. Unset leaves the author to git.
    GITHUB_APP_BOT_USER_ID: v.optional(v.string()),
    // Backend auth mode (docs/specs/auth-adapters.md#opt-in). Unset means Clerk.
    AUTH_MODE: v.optional(v.union(v.literal("clerk"), v.literal("convex"))),
    // Convex Auth sign-up (docs/specs/auth-adapters.md#email-verification). Unset means "required".
    AUTH_EMAIL_VERIFICATION: v.optional(v.union(v.literal("required"), v.literal("off"))),
    // Resend, for invitation and auth emails. Without a key, verified sign-up is refused.
    RESEND_API_KEY: v.optional(v.string()),
    EMAIL_FROM: v.optional(v.string()),
    // The help line at the bottom of every email. Unset leaves the line out.
    SUPPORT_EMAIL: v.optional(v.string()),
    // Google sign-in (docs/specs/auth-adapters.md#configuration). Unset means off.
    AUTH_GOOGLE_CLIENT_ID: v.optional(v.string()),
    AUTH_GOOGLE_CLIENT_SECRET: v.optional(v.string()),
    // Signs the CLI thread context (docs/specs/agent-attribution.md). Unset means agent attribution is off.
    THREAD_CONTEXT_SECRET: v.optional(v.string()),
  },
});
// Convex Auth (docs/specs/auth-adapters.md). Mounted in every auth mode; empty outside `convex`.
app.use(auth);
app.use(authEmail);
app.use(authPassword);
// Optional env needs patches/@convex-dev__auth@2.1.0.patch. Not /oauth/google: http.ts already serves /oauth/register and /oauth/token for MCP.
app.use(authGoogle, {
  httpPrefix: "/auth/google",
  env: { CLIENT_ID: app.env.AUTH_GOOGLE_CLIENT_ID, CLIENT_SECRET: app.env.AUTH_GOOGLE_CLIENT_SECRET },
});
app.use(migrations);
app.use(resend);
// Live collaborative docs (convex/lib/collaboration/sync.ts).
app.use(prosemirrorSync);
// Who is in a live doc (convex/lib/collaboration/sync.ts).
app.use(presence);
export default app;
