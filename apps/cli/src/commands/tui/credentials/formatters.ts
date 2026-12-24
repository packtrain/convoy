import stringWidth from "string-width";
import { MANAGED_PROVIDER_LABELS } from "../../../lib/config/provider-keys.js";
import { MANAGED_RUNTIME_LABELS, type Binding } from "../../../lib/config/credentials/validators.js";
import { pendingProfiles, sameBinding } from "./workflow.js";
import type { BindingRow, Entry } from "./validators.js";
import type { EnvironmentMode } from "../../environment/validators.js";

export const providerLabel = (entry: Pick<Entry, "provider" | "region">) =>
  `${MANAGED_PROVIDER_LABELS[entry.provider] ?? entry.provider}${entry.region ? ` ${entry.region}` : ""}`;
export const assignmentNames = (rows: BindingRow[]) => rows.map(row => `${row.profile} (${MANAGED_RUNTIME_LABELS[row.runtime]})`).join(", ") || "none";

export function entryLine(entry: Entry, assigned: number, width = Infinity) {
  const iam = entry.auth === "iam";
  const kind = entry.provider === "cursor" ? "" : " key";
  const rest = (label: string, of: Pick<Entry, "provider" | "region"> = entry) => ` · ${providerLabel(of)}${label} · ${entry.enabled ? "enabled" : "disabled"}`;
  const full = rest(iam ? " instance role" : kind), count = ` · ${assigned} assigned`;
  // The revision ends the row, and goes whole where it doesn't fit. A keyless entry has only one.
  const all = `${entry.name}${full}${count} · rev ${entry.revision}`;
  if (!iam && stringWidth(all) <= width) return all;
  // A long name gives way next, then the count, "instance" and the Region, so the state always shows. The editor's heading has the name whole.
  const label = iam ? " role" : kind, room = (text: string) => width - stringWidth(text);
  const tail = [full + count, full, rest(label)].find(text => room(text) >= Math.min(8, stringWidth(entry.name))) ?? rest(label, { provider: entry.provider });
  const space = Math.max(8, room(tail));
  return (stringWidth(entry.name) > space ? `${entry.name.slice(0, space - 1)}…` : entry.name) + tail;
}

export function bindingLabel(binding: Binding, entries: Entry[], mode?: EnvironmentMode) {
  if (binding.mode === "native") return `Native login${mode === "shared" ? " (this account)" : mode === "isolated" ? " (private shell)" : ""}`;
  if (binding.mode === "disabled") return "Unassigned · runtime disabled";
  const entry = entries.find(value => value.name === binding.name);
  return `${binding.name}${entry?.auth === "iam" ? " · instance role" : ""}${entry?.enabled === false ? " (disabled)" : ""}`;
}

/** Service-reported application of the saved binding; never inferred from a save. Auth outcomes are Codex-only. */
export function delivery(row: BindingRow) {
  const project = row.project;
  if (!project || project.pending === undefined) return project ? `applied unknown (${project.state})` : "default native login";
  if (["failed", "blocked"].includes(project.state)) return `connection ${project.state}`;
  if (pendingProfiles([row]).length) return "pending reconnect · [u] Reload project";
  if (row.runtime !== "codex") return "applied";
  const result = project.authResult?.result;
  if (result && !["configured", "request-succeeded"].includes(result)) return `failed: ${result}`;
  return project.verified ? "applied · request succeeded" : "applied";
}

/** Draft effect beside a row, including the same-runtime credential it replaces. */
export function draftNote(row: BindingRow, value: Binding) {
  if (sameBinding(value, row.saved)) return delivery(row);
  if (value.mode === "managed" && row.saved.mode === "managed") return `unsaved · replaces ${row.saved.name}`;
  return `unsaved · was ${row.saved.mode === "managed" ? row.saved.name : row.saved.mode === "native" ? "native login" : "unassigned"}`;
}
