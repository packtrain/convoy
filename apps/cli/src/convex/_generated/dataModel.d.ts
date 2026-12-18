// A file, not a symlink, so a Windows checkout builds (OS-2982). Loose on purpose, like the old link:
// it never resolved the web schema. The backend validates every argument.
import type { GenericId } from "convex/values";
export type TableNames = string;
export type Id<TableName extends TableNames> = GenericId<TableName>;
