"use client";

import { MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/**
 * Opens the new-thread composer with a PR or Issue attached, at `appRoute.projectThreadsWithPreselection`.
 * Specs: github-integration.md → Pull requests in threads, github-issues.md → Attached issues.
 */
export function StartThreadButton({ href, className }: { href: RouteTarget; className?: string }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label="Start thread" title="Start thread" className={cn("shrink-0", className)} asChild>
      <AppLink href={href}>
        <MessageSquarePlus />
      </AppLink>
    </Button>
  );
}
