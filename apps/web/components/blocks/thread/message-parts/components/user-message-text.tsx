import { useQuery } from "convex/react";
import { SlashCommandDisplayText } from "@/lib/slash-commands/display";

import { PullRequestReferenceChip } from "@/components/blocks/integrations";
import { ModelMentionPill } from "@/components/blocks/thread/model-mentions";
import { SentMessageText } from "@/components/blocks/thread/sent-attachment-references";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { splitModelMentions } from "@/lib/threads/model-mentions";
import { splitPullRequestMentions } from "@/lib/threads/pull-request-mentions";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import type { ThreadMessageAttachment } from "@/components/blocks/thread/response-attachments";

interface UserMessageTextProps {
  text: string;
  messageId?: string;
  attachments?: ThreadMessageAttachment[];
  /** The thread's project; its connected repositories fill the PR chips' hover cards. */
  projectId?: Id<"projects">;
}

const NO_REPOS: readonly { owner: string; name: string }[] = [];

export function UserMessageText({ text, messageId, attachments, projectId }: UserMessageTextProps) {
  const route = useOptionalCurrentOrgProject();
  // One subscription per organization, shared with PullRequestLink and the composer's `#` menu.
  const repos = useQuery(api.integrations.github.core.listLinkTargets, route ? { organizationId: route.organizationId } : "skip") ?? NO_REPOS;
  if (messageId && attachments?.length) {
    return <SentMessageText key={messageId} text={text} messageId={messageId} attachments={attachments} repos={repos} projectId={projectId} />;
  }
  return (
    <span className="whitespace-pre-wrap wrap-anywhere">
      {splitModelMentions(text).map((part, index) =>
        part.type === "model" ? (
          <ModelMentionPill key={index} mention={part.mention} />
        ) : (
          splitPullRequestMentions(part.value, repos).map((segment, segmentIndex) =>
            segment.type === "pullRequest" ? (
              <PullRequestReferenceChip key={`${index}-${segmentIndex}`} pullRequest={segment.mention} projectId={projectId} />
            ) : (
              <SlashCommandDisplayText key={`${index}-${segmentIndex}`} text={segment.value} />
            )
          )
        )
      )}
    </span>
  );
}
