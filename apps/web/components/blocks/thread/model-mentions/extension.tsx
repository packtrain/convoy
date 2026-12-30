"use client";

import { serializeModelMention, toModelMention } from "@/lib/threads/mention-links";
import { createMentionLinkNode } from "../mention-link-node";
import { ModelMentionPill } from "./pill";

/** Serializes as `@[label](model:runtime/model)`. */
export const ModelMentionNode = createMentionLinkNode({
  name: "modelMention",
  tag: "model-mention",
  attributes: ["runtime", "model", "label"],
  parse: toModelMention,
  serialize: serializeModelMention,
  Pill: ModelMentionPill,
});
