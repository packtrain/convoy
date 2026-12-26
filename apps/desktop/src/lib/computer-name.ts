import { ConvexClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import type { ConfigInfo, ProfileInfo } from "./backend";

/**
 * The computer's name in Convoy is the server-side name of its connections, so a rename
 * on the web and one here are the same thing. Spec: docs/specs/desktop-app.md#computer-name
 */

const TIMEOUT_MS = 10_000;

/** Explicit because the generated api types collapse to `any` through the _generated symlink. */
interface ConnectionRow {
  _id: string;
  profileKey?: string;
  name: string;
}

/** Runs `action` with the profile's row, or null when it has never connected. */
async function withConnection<T>(
  profile: ProfileInfo,
  action: (client: ConvexClient, row: ConnectionRow | null) => T | Promise<T>
): Promise<T> {
  const client = new ConvexClient(profile.url);
  const work = client
    .query(api.cli.profiles.listByProject, { projectId: profile.projectId, apiKey: profile.apiKey })
    .then((rows: ConnectionRow[]) => action(client, rows.find((row) => row.profileKey === profile.key) ?? null));
  // A Convex client waits for the network forever.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Can't reach Convoy. Check your internet connection.")), TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    void client.close();
  }
}

/** Null until the primary connection has registered once. */
export function loadComputerName(config: ConfigInfo): Promise<string | null> {
  const primary = config.profiles.find((profile) => profile.key === config.primaryProfile);
  return primary ? withConnection(primary, (_, row) => row?.name ?? null) : Promise.resolve(null);
}

/** Renames the connections that carry the current name; ones named separately on the web keep theirs. */
export async function renameComputer(config: ConfigInfo, current: string, next: string): Promise<void> {
  await Promise.all(
    config.profiles.map((profile) =>
      withConnection(profile, async (client, row) => {
        if (row?.name !== current) return;
        await client.mutation(api.cli.profiles.rename, { profileId: row._id, name: next, apiKey: profile.apiKey });
      })
    )
  );
}
