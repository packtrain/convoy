import { Command } from "commander";
import { listThreadsCommand } from "./list.js";
import { getThreadCommand } from "./get.js";
import { listThreadMessagesCommand } from "./messages.js";
import { createThreadCommand } from "./create.js";
import { sendThreadMessageCommand } from "./send.js";
import { listScheduledMessagesCommand, unscheduleMessageCommand } from "./scheduled.js";
import { markThreadDoneCommand } from "./done.js";
import { renameThreadCommand } from "./rename.js";
import { stopThreadCommand } from "./stop.js";
import { attachToResponseCommand } from "./attach.js";
import { attachTaskToThreadCommand } from "./attach-task.js";
import { attachPullRequestToThreadCommand } from "./attach-pr.js";
import { attachIssueToThreadCommand } from "./attach-issue.js";
import { watchPullRequestCommand } from "./watch-pr.js";
import { unwatchPullRequestCommand } from "./unwatch-pr.js";
import { subscribeThreadCommand } from "./subscribe.js";
import { unsubscribeThreadCommand } from "./unsubscribe.js";
import { answerThreadCommand } from "./answer.js";
import { rerunChecksCommand } from "./rerun-checks.js";
import { createPullRequestCommand } from "./create-pr.js";
import { listThreadChecksCommand } from "./checks.js";
import { readGuideCommand } from "./read-guide.js";
import { submitGuideCommand } from "./submit-guide.js";
import { moveWorktreeCommand } from "./move-worktree.js";

export const threadsCommand = new Command("threads")
  .description("CLI thread commands")
  .addCommand(listThreadsCommand)
  .addCommand(getThreadCommand)
  .addCommand(listThreadMessagesCommand)
  .addCommand(createThreadCommand)
  .addCommand(sendThreadMessageCommand)
  .addCommand(listScheduledMessagesCommand)
  .addCommand(unscheduleMessageCommand)
  .addCommand(markThreadDoneCommand)
  .addCommand(renameThreadCommand)
  .addCommand(stopThreadCommand)
  .addCommand(subscribeThreadCommand)
  .addCommand(unsubscribeThreadCommand)
  .addCommand(answerThreadCommand)
  .addCommand(attachTaskToThreadCommand)
  .addCommand(attachPullRequestToThreadCommand)
  .addCommand(createPullRequestCommand)
  .addCommand(attachIssueToThreadCommand)
  .addCommand(watchPullRequestCommand)
  .addCommand(unwatchPullRequestCommand)
  .addCommand(rerunChecksCommand)
  .addCommand(attachToResponseCommand)
  .addCommand(listThreadChecksCommand)
  .addCommand(submitGuideCommand)
  .addCommand(readGuideCommand)
  .addCommand(moveWorktreeCommand);
