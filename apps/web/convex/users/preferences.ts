import type { Id } from "../_generated/dataModel";
import { query, mutation } from "../_generated/server";
import { v, ConvexError } from "convex/values";
import { getOptionalAuthenticatedUser, getAuthenticatedUser } from "../lib/access/auth";
import {
  threadSortByValidator,
  cliFavoriteComboValidator,
  sectionHeaderStyleValidator,
  sectionColorStyleValidator,
  MAX_CLI_FAVORITE_COMBOS,
  type CliFavoriteCombo,
} from "../lib/contracts/validators";
import { buildPatch } from "../lib/shared/patch";
import { getPreferencesByUser, insertPreferences, updatePreferences, type UserPreferencesPatch } from "./lib/userPreferencesRepo";

const DEFAULTS = {
  threadSortBy: "lastActivity" as const,
  threadCompactLayout: true,
  threadGroupDone: true,
  threadShowOfflineClis: true,
  pullRequestCompactLayout: true,
  continueAfterUsageLimit: false,
  continueAfterApiError: false,
  cliFavoriteCombos: [] as CliFavoriteCombo[],
  sectionHeaderStyle: "compact" as const,
  sectionColorStyle: "tint" as const,
  gettingStartedDismissedAt: null,
  pinnedProjectIds: [] as Id<"projects">[],
};

const preferencesReturnValidator = v.object({
  threadSortBy: threadSortByValidator,
  threadCompactLayout: v.boolean(),
  threadGroupDone: v.boolean(),
  threadShowOfflineClis: v.boolean(),
  pullRequestCompactLayout: v.boolean(),
  continueAfterUsageLimit: v.boolean(),
  continueAfterApiError: v.boolean(),
  cliFavoriteCombos: v.array(cliFavoriteComboValidator),
  sectionHeaderStyle: sectionHeaderStyleValidator,
  sectionColorStyle: sectionColorStyleValidator,
  gettingStartedDismissedAt: v.union(v.number(), v.null()),
  /** Read only: api.projects.pinned changes them. */
  pinnedProjectIds: v.array(v.id("projects")),
});

export const get = query({
  args: {},
  returns: preferencesReturnValidator,
  handler: async (ctx) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    if (!user) {
      return DEFAULTS;
    }

    const prefs = await getPreferencesByUser(ctx, user._id);
    if (!prefs) {
      return DEFAULTS;
    }

    return {
      threadSortBy: prefs.threadSortBy ?? DEFAULTS.threadSortBy,
      threadCompactLayout: prefs.threadCompactLayout ?? DEFAULTS.threadCompactLayout,
      threadGroupDone: prefs.threadGroupDone ?? DEFAULTS.threadGroupDone,
      threadShowOfflineClis: prefs.threadShowOfflineClis ?? DEFAULTS.threadShowOfflineClis,
      pullRequestCompactLayout: prefs.pullRequestCompactLayout ?? DEFAULTS.pullRequestCompactLayout,
      continueAfterUsageLimit: prefs.continueAfterUsageLimit ?? DEFAULTS.continueAfterUsageLimit,
      continueAfterApiError: prefs.continueAfterApiError ?? DEFAULTS.continueAfterApiError,
      cliFavoriteCombos: prefs.cliFavoriteCombos ?? DEFAULTS.cliFavoriteCombos,
      sectionHeaderStyle: prefs.sectionHeaderStyle ?? DEFAULTS.sectionHeaderStyle,
      sectionColorStyle: prefs.sectionColorStyle ?? DEFAULTS.sectionColorStyle,
      gettingStartedDismissedAt: prefs.gettingStartedDismissedAt ?? DEFAULTS.gettingStartedDismissedAt,
      pinnedProjectIds: prefs.pinnedProjectIds ?? DEFAULTS.pinnedProjectIds,
    };
  },
});

export const upsert = mutation({
  args: {
    threadSortBy: v.optional(threadSortByValidator),
    threadCompactLayout: v.optional(v.boolean()),
    threadGroupDone: v.optional(v.boolean()),
    threadShowOfflineClis: v.optional(v.boolean()),
    pullRequestCompactLayout: v.optional(v.boolean()),
    continueAfterUsageLimit: v.optional(v.boolean()),
    continueAfterApiError: v.optional(v.boolean()),
    cliFavoriteCombos: v.optional(v.array(cliFavoriteComboValidator)),
    sectionHeaderStyle: v.optional(sectionHeaderStyleValidator),
    sectionColorStyle: v.optional(sectionColorStyleValidator),
    gettingStartedDismissedAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);

    if (args.cliFavoriteCombos && args.cliFavoriteCombos.length > MAX_CLI_FAVORITE_COMBOS) {
      throw new ConvexError(`At most ${MAX_CLI_FAVORITE_COMBOS} favorites are allowed`);
    }

    const existing = await getPreferencesByUser(ctx, user._id);

    if (existing) {
      await updatePreferences(
        ctx,
        existing._id,
        buildPatch<UserPreferencesPatch>({
          threadSortBy: args.threadSortBy,
          threadCompactLayout: args.threadCompactLayout,
          threadGroupDone: args.threadGroupDone,
          threadShowOfflineClis: args.threadShowOfflineClis,
          pullRequestCompactLayout: args.pullRequestCompactLayout,
          continueAfterUsageLimit: args.continueAfterUsageLimit,
          continueAfterApiError: args.continueAfterApiError,
          cliFavoriteCombos: args.cliFavoriteCombos,
          sectionHeaderStyle: args.sectionHeaderStyle,
          sectionColorStyle: args.sectionColorStyle,
          gettingStartedDismissedAt: args.gettingStartedDismissedAt,
        })
      );
    } else {
      await insertPreferences(ctx, user._id, {
        threadSortBy: args.threadSortBy ?? DEFAULTS.threadSortBy,
        threadCompactLayout: args.threadCompactLayout ?? DEFAULTS.threadCompactLayout,
        threadGroupDone: args.threadGroupDone ?? DEFAULTS.threadGroupDone,
        threadShowOfflineClis: args.threadShowOfflineClis ?? DEFAULTS.threadShowOfflineClis,
        pullRequestCompactLayout: args.pullRequestCompactLayout ?? DEFAULTS.pullRequestCompactLayout,
        continueAfterUsageLimit: args.continueAfterUsageLimit ?? DEFAULTS.continueAfterUsageLimit,
        continueAfterApiError: args.continueAfterApiError ?? DEFAULTS.continueAfterApiError,
        cliFavoriteCombos: args.cliFavoriteCombos ?? DEFAULTS.cliFavoriteCombos,
        sectionHeaderStyle: args.sectionHeaderStyle ?? DEFAULTS.sectionHeaderStyle,
        sectionColorStyle: args.sectionColorStyle ?? DEFAULTS.sectionColorStyle,
        gettingStartedDismissedAt: args.gettingStartedDismissedAt,
      });
    }

    return null;
  },
});
