type Namesake = { _id: string; name: string; createdAt: number };

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const SHORT = [{ month: "short", day: "numeric" }, { dateStyle: "short" }, { timeStyle: "short" }] as const;
// The first that differs for every namesake is used. The end of the ID is how the mention menu does it (use-resource-mentions.ts).
const FULL_LABELS = [
  ({ createdAt }: Namesake) => DAY.format(createdAt),
  ({ createdAt }: Namesake) => TIME.format(createdAt),
  ({ _id, createdAt }: Namesake) => `${DAY.format(createdAt)} · ${_id.slice(-5)}`,
  ({ _id }: Namesake) => _id,
];
// For a folder card, where the full label is in the tooltip.
const SHORT_LABELS = [
  ...SHORT.map((options) => new Intl.DateTimeFormat(undefined, options)).map((format) => ({ createdAt }: Namesake) => format.format(createdAt)),
  ({ _id }: Namesake) => _id.slice(-5),
  ({ _id }: Namesake) => _id,
];

/** What tells folders of one name apart where they show together: the day each was made, and more when the days match. */
export function folderDistinctions(folders: readonly Namesake[], length: "full" | "short" = "full"): Map<string, string> {
  const distinctions = new Map<string, string>();
  for (const namesakes of Map.groupBy(folders, (folder) => folder.name.toLowerCase()).values()) {
    if (namesakes.length === 1) continue;
    for (const label of length === "short" ? SHORT_LABELS : FULL_LABELS) {
      const labels = namesakes.map(label);
      if (new Set(labels).size < labels.length) continue;
      namesakes.forEach((folder, index) => distinctions.set(folder._id, labels[index]));
      break;
    }
  }
  return distinctions;
}
