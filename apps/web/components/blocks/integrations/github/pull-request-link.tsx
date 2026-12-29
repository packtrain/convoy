"use client";

import { useCallback, type HTMLAttributeAnchorTarget, type MouseEvent, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { isSameRepository, parseAttachedPullRequest, toAttachedPullRequest, type AttachedPullRequest } from "@/convex/lib/contracts/github";
import { useAppConvexAuth } from "@/lib/auth/hooks";
import { AppLink, appRoute, shouldHandleInPlaceNavigation, useNavigation, type RouteTarget } from "@/lib/navigation";
import { useOptionalCurrentOrgProject, type CurrentOrgProjectRoute } from "@/lib/routing/current-org-project-context";

/** Opens a PR in the host's sidebar; `repo` is `owner/name` or a repository ID. False when the host can't show it, so the link navigates. */
export type OpenPullRequest = (repo: string, number: number) => boolean;

type PullRequestLinkProps = {
  url: string;
  className?: string;
  title?: string;
  "aria-label"?: string;
  /** Inside a row that is itself a link: a `role="link"` span, since an anchor may not nest in one. */
  nestedInLink?: boolean;
  /** Takes plain clicks on a connected repository's PR; not used with `nestedInLink`. */
  onOpen?: OpenPullRequest;
  /** Replaces the reader page as the target when the current project connects the repository. */
  hrefInProject?: (pullRequest: AttachedPullRequest) => RouteTarget;
  /** For links inside Convoy; GitHub always opens in a new tab. */
  target?: HTMLAttributeAnchorTarget;
  children: ReactNode;
};

/** The organization's connected repositories: one subscription, shared by every PR link on screen. */
function useLinkTargets(route: CurrentOrgProjectRoute | null) {
  const { isAuthenticated } = useAppConvexAuth();
  return useQuery(api.integrations.github.core.listLinkTargets, isAuthenticated && route ? { organizationId: route.organizationId } : "skip");
}

/** Names the PR behind a link's `repo` and number, null unless the current project connects its repository. */
export function useResolvePullRequest(): (repo: string, number: number) => AttachedPullRequest | null {
  const route = useOptionalCurrentOrgProject();
  const targets = useLinkTargets(route);
  return useCallback(
    (repo, number) => {
      const named = parseAttachedPullRequest(`${repo}#${number}`);
      const target = targets?.find(
        (candidate) => candidate.projectAlias === route?.projectAlias && (named ? isSameRepository(candidate, named) : candidate.repositoryId === repo)
      );
      return target ? (named ?? toAttachedPullRequest({ owner: target.owner, name: target.name, number })) : null;
    },
    [route?.projectAlias, targets]
  );
}

/**
 * A PR link that opens Convoy's reader when the PR's repository is connected
 * to a project the viewer can read, and GitHub in a new tab otherwise
 * (docs/specs/github-integration.md#pr-reader-and-existing-links).
 */
export function PullRequestLink(props: PullRequestLinkProps) {
  const route = useOptionalCurrentOrgProject();
  const pullRequest = route ? parseAttachedPullRequest(props.url) : null;
  return route && pullRequest ? (
    <ConnectedPullRequestLink {...props} route={route} pullRequest={pullRequest} />
  ) : (
    <ExternalPullRequestLink {...props} />
  );
}

function ConnectedPullRequestLink({
  route,
  pullRequest,
  ...props
}: PullRequestLinkProps & { route: CurrentOrgProjectRoute; pullRequest: AttachedPullRequest }) {
  const targets = useLinkTargets(route);
  const matches = (targets ?? []).filter((target) => isSameRepository(target, pullRequest));
  // Prefer the project the viewer is in when several connect the repository.
  const target = matches.find((candidate) => candidate.projectAlias === route.projectAlias) ?? matches[0];
  if (!target) {
    return <ExternalPullRequestLink {...props} />;
  }
  const { onOpen, hrefInProject } = props;
  const href =
    hrefInProject && target.projectAlias === route.projectAlias
      ? hrefInProject(pullRequest)
      : appRoute.projectPullRequest(route.organizationSlug, target.projectAlias, target.repositoryId, pullRequest.number);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (onOpen && shouldHandleInPlaceNavigation(event) && onOpen(`${pullRequest.owner}/${pullRequest.name}`, pullRequest.number)) {
      event.preventDefault();
    }
  };
  return <InternalPullRequestLink {...props} href={href} onClick={onClick} />;
}

function InternalPullRequestLink({
  href,
  onClick,
  nestedInLink,
  children,
  ...rest
}: PullRequestLinkProps & { href: RouteTarget; onClick: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  const navigation = useNavigation();
  if (!nestedInLink) {
    return (
      <AppLink href={href} target={rest.target} onClick={onClick} className={rest.className} title={rest.title} aria-label={rest["aria-label"]}>
        {children}
      </AppLink>
    );
  }
  return (
    <NestedLink {...rest} onOpen={() => navigation.push(href)}>
      {children}
    </NestedLink>
  );
}

function ExternalPullRequestLink({ url, nestedInLink, children, ...rest }: PullRequestLinkProps) {
  if (!nestedInLink) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className={rest.className} title={rest.title} aria-label={rest["aria-label"]}>
        {children}
      </a>
    );
  }
  return (
    <NestedLink {...rest} onOpen={() => window.open(url, "_blank", "noopener,noreferrer")}>
      {children}
    </NestedLink>
  );
}

function NestedLink({
  onOpen,
  children,
  className,
  title,
  "aria-label": ariaLabel,
}: Omit<PullRequestLinkProps, "url" | "nestedInLink" | "onOpen"> & { onOpen: () => void }) {
  return (
    <span
      role="link"
      tabIndex={0}
      title={title}
      aria-label={ariaLabel}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onOpen();
      }}
    >
      {children}
    </span>
  );
}
