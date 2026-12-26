"use client";

import { useEffect } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { preloadMarkdownHighlighter, type MarkdownCodeThemes } from "@/lib/code-highlighting/markdown-code-plugin";
import { useCodeTheme } from "@/lib/threads/hooks/use-diff-theme";
import { preloadThreadBootstrap } from "@/lib/threads/thread-bootstrap-cache";

/**
 * Starts the project, thread detail, and transcript bootstrap queries from
 * `OrganizationLayout` as soon as auth is ready, before `organizations.core.getBySlug`
 * resolves (OS-3193). Staying mounted across the skeleton-to-shell transition lets
 * Convex deduplicate these subscriptions with `ThreadLayout` and `ThreadWorkspace`
 * at zero extra read cost. Also starts the code highlighting worker (OS-3192).
 */
export function ThreadRoutePreloader({
  organizationSlug,
  projectAlias,
  threadId,
}: {
  organizationSlug: string;
  projectAlias: string;
  threadId: string;
}) {
  const convex = useConvex();
  useQuery(api.projects.core.getByAlias, {
    organizationSlug,
    alias: projectAlias,
  });
  useQuery(api.cli.threads.core.get, { threadId });
  useQuery(api.cli.threads.core.getStreamMetadata, { threadId });

  useEffect(() => {
    preloadThreadBootstrap(convex, threadId);
  }, [convex, threadId]);

  const { markdown: codeThemes } = useCodeTheme();
  useEffect(() => {
    preloadMarkdownHighlighter([...codeThemes] as MarkdownCodeThemes);
  }, [codeThemes]);

  return null;
}
