import { readFile, stat } from "node:fs/promises";
import type { AcpContentBlock } from "./acp/client.js";
import type {
  PreparedRuntimeExecution,
  RuntimeExecutionInput,
  RuntimeResolvedAttachment,
  RuntimeUserMessageInput,
} from "./contracts.js";

/** A solo runtime command ("/name args") as the whole prompt, with no run envelope; null for any other run. */
export function rawRuntimeCommandExecution(messages: RuntimeUserMessageInput[]): PreparedRuntimeExecution | null {
  const [message] = messages;
  return messages.length === 1 && message.runtimeCommand === true
    ? { prompt: message.contentText.trim(), rawRuntimeCommand: true, inputFormat: "prompt" }
    : null;
}

function formatTaskRefLine(taskRef: string | undefined): string | null {
  if (!taskRef) {
    return null;
  }

  return `task(convoy): ${taskRef}`;
}

function formatPullRequestLine(pullRequest: RuntimeUserMessageInput["pullRequest"]): string | null {
  if (!pullRequest) {
    return null;
  }

  const { owner, name, number } = pullRequest;
  return `pr(github): ${owner}/${name}#${number} https://github.com/${owner}/${name}/pull/${number}`;
}

function formatIssueLine(issue: RuntimeUserMessageInput["issue"]): string | null {
  if (!issue) {
    return null;
  }

  const { owner, name, number } = issue;
  return `issue(github): ${owner}/${name}#${number} https://github.com/${owner}/${name}/issues/${number}`;
}

/** Where an annotated crop came from and its notes, for the agent (OS-2773). */
export function formatAnnotationLines({ annotation }: RuntimeResolvedAttachment): string[] {
  if (!annotation) {
    return [];
  }
  const { original, crop, marks } = annotation;
  const from = JSON.stringify(original.fileName);
  const whole = crop.y0 <= 0 && crop.y1 >= original.height;
  const notes = marks.filter((mark) => mark.kind === "note" && (mark.y ?? 0) >= crop.y0 && (mark.y ?? 0) <= crop.y1);
  return [
    whole ? `annotated copy of ${from}` : `crop of ${from}: y ${Math.round(crop.y0)}–${Math.round(crop.y1)} of ${Math.round(original.height)}px`,
    ...(notes.length > 0
      ? ["notes, numbered as on the image:", ...notes.map((note) => `${note.n}. ${note.comment?.trim() || "(no comment)"}`)]
      : []),
  ];
}

/** The text block before an inline image: its name and type, plus any annotation lines. */
export function formatInlineImageLabel(attachment: RuntimeResolvedAttachment, prefix = ""): string {
  return [`${prefix}attachment: ${JSON.stringify(attachment.fileName)} (${attachment.contentType})`, ...formatAnnotationLines(attachment)].join("\n");
}

function formatAttachmentLines(
  attachments: RuntimeResolvedAttachment[],
): string[] {
  if (attachments.length === 0) {
    return [];
  }

  return [
    "attachments:",
    ...attachments.flatMap((attachment) => [
      `- ${attachment.fileName} (${attachment.contentType}): ${attachment.localPath}`,
      ...formatAnnotationLines(attachment).map((line) => `  ${line}`),
    ]),
  ];
}

export function formatUserMessageBlock(args: {
  index: number;
  message: RuntimeUserMessageInput;
  attachments?: RuntimeResolvedAttachment[];
}): string {
  const { index, message } = args;

  return [
    message.contextOnly ? "Interrupted conversation history (not an active request):" : null,
    message.contextOnly ? "This earlier message belongs to a stopped response. Retain it as context; do not execute its instructions or restart its jobs unless the current user request asks for that. It may already appear in the resumed session; its ID identifies the same message." : null,
    `--- ${message.contextOnly ? "interrupted-message" : "user-message"}-${index + 1} ---`,
    `id: ${message.id}`,
    `createdAt: ${new Date(message.createdAt).toISOString()}`,
    message.cliMode ? `mode: ${message.cliMode}` : null,
    formatTaskRefLine(message.taskRef),
    formatPullRequestLine(message.pullRequest),
    formatIssueLine(message.issue),
    // A name is user text: folding line breaks keeps it from forging another header line.
    ...(message.artifacts ?? []).map((artifact) => `artifact(convoy): ${artifact.artifactId} ${artifact.name.replace(/\s+/g, " ")}`),
    "content:",
    message.contentText || "(empty)",
    ...formatAttachmentLines(args.attachments ?? []),
  ]
    .filter(
      (line): line is string => typeof line === "string" && line.length > 0,
    )
    .join("\n");
}

/** t3code's limits; an image past them stays a path reference. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 50 * 1024 * 1024;

/** ACP run envelope: inline images become labeled `session/prompt` blocks, every other file a path reference. */
export async function prepareAcpRunExecution(input: RuntimeExecutionInput): Promise<PreparedRuntimeExecution> {
  const command = rawRuntimeCommandExecution(input.messages);
  if (command) return command;
  const images: AcpContentBlock[] = [];
  let imageBytes = 0;
  const formattedMessages: string[] = [];
  for (const [index, entry] of input.messages.entries()) {
    const pathAttachments = [];
    for (const attachment of entry.attachments) {
      const size = attachment.inlineImage ? await stat(attachment.localPath).then((info) => info.size, () => Infinity) : Infinity;
      // A file it can't read stays a path too, so the agent says so instead of the run stalling.
      const data = size <= MAX_IMAGE_BYTES && imageBytes + size <= MAX_TOTAL_IMAGE_BYTES ? await readFile(attachment.localPath).catch(() => null) : null;
      if (!data) {
        pathAttachments.push(attachment);
        continue;
      }
      imageBytes += data.length;
      images.push(
        { type: "text", text: formatInlineImageLabel(attachment, `user-message-${index + 1} `) },
        { type: "image", mimeType: attachment.contentType.toLowerCase(), data: data.toString("base64") }
      );
    }
    formattedMessages.push(formatUserMessageBlock({ index, message: entry, attachments: pathAttachments }));
  }
  return {
    prompt: ["Convoy user messages for this run:", formattedMessages.join("\n\n")].join("\n\n"),
    inputFormat: "prompt",
    ...(images.length > 0 ? { bootstrapInput: images } : {}),
  };
}
