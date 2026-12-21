import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import type { ApiKeyKind } from "../contracts/validators";
import { generateApiKey, getKeyPrefix, hashApiKey } from "./apiKeys";
import { deleteApiKey, listApiKeysByUserKindAndName, insertApiKey, type StoredApiKeyScope } from "../../apiKeys/lib/apiKeysRepo";

/** A worker key restricted to one project, sourced from `sourceKeyId`; `createProjectKey` and a team Space's setup share it. */
export function mintProjectWorkerKey(
  ctx: MutationCtx,
  userId: Id<"users">,
  props: { project: { _id: Id<"projects">; alias: string; organizationId: Id<"organizations"> }; sourceKeyId: Id<"apiKeys">; expiresAt: number | undefined }
): Promise<{ id: Id<"apiKeys">; key: string }> {
  return mintApiKey(ctx, userId, {
    name: `Convoy worker ${props.project.alias}`,
    kind: "project-worker",
    sourceKeyId: props.sourceKeyId,
    expiresAt: props.expiresAt,
    scope: { kind: "organization", organizationId: props.project.organizationId, projectIds: [props.project._id] },
  });
}

/** Insert one key without reading the user's others; `replaceSameName` first deletes every same-kind, same-name key.
 * No per-user cap; cleanup runs out of band. See docs/specs/permissions-system.md#api-key-lifecycle.
 * `userId` is undefined only for a team environment's key (cli-team-environments.md#identities).
 */
export async function mintApiKey(
  ctx: MutationCtx,
  userId: Id<"users"> | undefined,
  props: {
    name: string;
    expiresAt: number | undefined;
    scope: StoredApiKeyScope;
    kind?: ApiKeyKind;
    sourceKeyId?: Id<"apiKeys">;
    replaceSameName?: boolean;
  }
): Promise<{ id: Id<"apiKeys">; key: string }> {
  const { name, expiresAt, scope, kind, sourceKeyId, replaceSameName } = props;

  if (replaceSameName && userId) {
    for (const previous of await listApiKeysByUserKindAndName(ctx, userId, kind, name)) {
      await deleteApiKey(ctx, previous._id);
    }
  }

  const plaintextKey = generateApiKey();
  const keyHash = await hashApiKey(plaintextKey);
  const keyPrefix = getKeyPrefix(plaintextKey);

  const id = await insertApiKey(ctx, { name, keyHash, keyPrefix, expiresAt, scope, kind, sourceKeyId }, userId);

  return { id, key: plaintextKey };
}
