import { errors } from "@/convex/artifacts/errors";

type Namesake = { _id: string; name: string; createdAt: number };

/** How the folder labels here write a day. */
export const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
// The first that differs for every namesake is used. The end of the ID is how the mention menu does it (use-resource-mentions.ts).
const LABELS = [
  ({ createdAt }: Namesake) => DAY.format(createdAt),
  ({ createdAt }: Namesake) => TIME.format(createdAt),
  ({ _id, createdAt }: Namesake) => `${DAY.format(createdAt)} · ${_id.slice(-5)}`,
  ({ _id, createdAt }: Namesake) => `${DAY.format(createdAt)} · ${_id}`,
];

/** What tells folders of one name apart where they show together: the day each was made, and more when the days match. */
export function folderDistinctions(folders: readonly Namesake[]): Map<string, string> {
  const distinctions = new Map<string, string>();
  for (const namesakes of Map.groupBy(folders, (folder) => folder.name.toLowerCase()).values()) {
    if (namesakes.length === 1) continue;
    for (const label of LABELS) {
      const labels = namesakes.map(label);
      if (new Set(labels).size < labels.length) continue;
      namesakes.forEach((folder, index) => distinctions.set(folder._id, labels[index]));
      break;
    }
  }
  return distinctions;
}

type Counted = { kind: "artifact" | "folder" };
const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** "3 files and 1 folder", for a selection or what became of one. */
export function countItems(items: readonly Counted[]): string {
  const folders = items.filter((item) => item.kind === "folder").length;
  const files = items.length - folders;
  return [files > 0 && counted(files, "file"), folders > 0 && counted(folders, "folder")].filter(Boolean).join(" and ");
}

// The server's messages speak of one item; these read the same for several. Any other message is shown as it is.
const REASONS: Partial<Record<string, string>> = {
  [errors.ARTIFACT_NOT_FOUND]: "no longer there",
  [errors.ARTIFACT_FOLDER_NOT_FOUND]: "no longer there",
  [errors.ARTIFACT_MOVED]: "moved in the meantime",
  [errors.ARTIFACT_FOLDER_MOVED]: "moved in the meantime",
  [errors.ARTIFACT_FOLDER_OWNER_ONLY]: "only the owner can move a file into a private folder",
  [errors.ARTIFACT_FOLDER_VISIBILITY]: "team and private folders don't go into each other",
  [errors.ARTIFACT_FOLDER_INTO_ITSELF]: "a folder can't go into itself",
  [errors.ARTIFACT_FOLDER_NOT_EMPTY]: "not empty. A folder that looks empty may hold private files only their owner sees",
};

/** Why some of a selection was left out, one line per reason: "2 files left out: moved in the meantime". */
export function failureReasons(failed: readonly (Counted & { error: string })[]): string {
  return [...Map.groupBy(failed, ({ error }) => REASONS[error] ?? error)].map(([reason, items]) => `${countItems(items)} left out: ${reason}`).join("\n");
}
