"use client";

import { serializeResourceMention, toResourceMention } from "@/lib/threads/mention-links";
import { createMentionLinkNode } from "../mention-link-node";
import { ResourceMentionPill } from "./pill";

/** Serializes as `@[label](agent:<id>)`. */
export const ResourceMentionNode = createMentionLinkNode({
  name: "resourceMention",
  tag: "resource-mention",
  attributes: ["kind", "id", "label"],
  parse: toResourceMention,
  serialize: serializeResourceMention,
  Pill: ResourceMentionPill,
});
