import type { ComponentProps, ReactNode } from "react";
import { Bot, Check, Cpu, Gauge, SlidersHorizontal, Workflow as WorkflowIcon, type LucideIcon } from "lucide-react";
import type { WorkflowSelector } from "@/components/blocks/workflows/workflow-selector";
import type { Id } from "@/convex/_generated/dataModel";
import {
  CLI_TYPE_MAP,
  CLI_TYPE_SELECTOR_ORDER,
  getCliEffortOptions,
  getCliModelGroups,
  getCliModelOnKey,
  getCliModelOptions,
  getCliModes,
  isCliSelectable,
  offersCli,
  renderCliIcon,
  splitCliModelKey,
  type AvailableCliInfo,
  type CliModel,
  type CliTypeSlug,
} from "@/lib/cli-runtime-ui/registry";
import { loadRememberedNewThreadCliSelection } from "@/lib/threads/remembered-new-thread-cli-models";
import { RESOURCE_KINDS, toResourceItems } from "../resource-mentions";
import type { ThreadAgentSelectorAgent } from "../thread-agent-selector";
import type { MentionCategory, MentionNote, MentionSources } from "./categories";
import { MIXED_LIST_ROWS, pendingNote, ResourceIcon, RowText, searchByName } from "./rows";

type RuntimeSelection = { cliType: CliTypeSlug; cliModel: CliModel | undefined; availableClis: AvailableCliInfo[] | undefined };

/** The composer's own controls, each null while it can't be changed (docs/specs/cli-composer-file-mentions.md#thread-settings-os-3446). */
export interface ThreadSettingControls {
  agent: { agents: readonly ThreadAgentSelectorAgent[]; value: string | undefined; onChange: (agentId: string | undefined) => void } | null;
  workflow: Pick<ComponentProps<typeof WorkflowSelector>, "value" | "onChange"> | null;
  /** Without `onCliTypeChange` the runtime is fixed. */
  model: (RuntimeSelection & { onCliTypeChange?: (cliType: CliTypeSlug) => void; onCliModelChange: (model: CliModel) => void }) | null;
  mode: { cliType: CliTypeSlug; value: string | undefined; onChange: (mode: string) => void } | null;
  effort: (RuntimeSelection & { value: string | undefined; onChange: (effort: string) => void }) | null;
}

export type ThreadSettingKey = keyof ThreadSettingControls;
type Control<K extends ThreadSettingKey> = NonNullable<ThreadSettingControls[K]>;

interface SettingOption<K extends ThreadSettingKey> {
  id: string;
  name: string;
  hint?: string;
  distinction?: string;
  /** What else finds it. */
  keywords?: string[];
  icon: ReactNode;
  current: boolean;
  set: (control: Control<K>) => void;
}

/** A setting's options are what its visible control lists, and picking one calls that control's handler. */
function settingCategory<K extends ThreadSettingKey>({
  key,
  unavailable,
  options,
  ...category
}: Pick<MentionCategory, "label" | "alias" | "icon"> & {
  key: K;
  /** Said under the setting's own prefix where the composer can't change it. */
  unavailable: string;
  options: (control: Control<K>, sources: MentionSources) => SettingOption<K>[] | MentionNote;
}): MentionCategory & { key: K } {
  return {
    ...category,
    key,
    prefix: key,
    search: ({ sources, query, scoped }) => {
      const control = sources.settings?.[key];
      if (!control) return { rows: [], ...(scoped ? { note: { text: unavailable, searching: false } } : {}) };
      const found = options(control, sources);
      if (!Array.isArray(found)) return { rows: [], note: found };
      const { matches, rank } = searchByName(found, query, ({ name, keywords = [] }) => [name, ...keywords], { insideWords: true });
      return {
        rank,
        rows: (scoped || !query ? matches : matches.slice(0, MIXED_LIST_ROWS)).map(({ id, name, hint, distinction, icon, current, set }) => ({
          key: `${key}:${id}`,
          current,
          content: (
            <>
              {icon}
              <RowText name={name} hint={hint} />
              {distinction ? <span className="shrink-0 text-xs text-muted-foreground">{distinction}</span> : null}
              {current ? <Check role="img" aria-label="Current" className="size-4 shrink-0" /> : null}
              {!scoped && query ? <span className="shrink-0 text-xs text-muted-foreground">Set {key}</span> : null}
            </>
          ),
          pick: {
            type: "set",
            set: (controls) => {
              const latest = controls[key];
              // Picking the current one changes nothing; the workflow picker's own row would deselect it.
              if (latest && !current) set(latest);
            },
          },
        })),
      };
    },
  };
}

const icon = (Icon: LucideIcon) => <Icon className="size-4 shrink-0" />;

/** Every `@@` setting, in menu order. Adding one here gives it a filter, its prefixes, a section and keyboard selection. */
export const SETTING_CATEGORIES: readonly (MentionCategory & { key: ThreadSettingKey })[] = [
  settingCategory({
    key: "agent",
    label: RESOURCE_KINDS.agent.plural,
    alias: "a",
    icon: Bot,
    unavailable: "This thread's agent can't be changed",
    options: ({ agents, value }) => [
      { id: "", name: "No agent", icon: icon(Bot), current: value === undefined, set: ({ onChange }) => onChange(undefined) },
      ...toResourceItems("agent", agents).map((item) => ({
        id: item.id,
        name: item.label,
        hint: item.hint,
        distinction: item.distinction,
        icon: <ResourceIcon kind="agent" item={item} />,
        current: value === item.id,
        set: ({ onChange }: Control<"agent">) => onChange(item.id),
      })),
    ],
  }),
  settingCategory({
    key: "workflow",
    label: RESOURCE_KINDS.workflow.plural,
    alias: "w",
    icon: WorkflowIcon,
    unavailable: "A workflow can't be started from here",
    options: ({ value }, { resources }) => {
      // Null where nothing reads the list, as before the project loads.
      const list = resources ? resources.items.workflow : null;
      if (list !== null && !Array.isArray(list)) return pendingNote(list, "workflows");
      return [
        ...(value ? [{ id: "", name: "No workflow", icon: icon(WorkflowIcon), current: false, set: ({ onChange }: Control<"workflow">) => onChange(null) }] : []),
        ...(list ?? []).map((item) => ({
          id: item.id,
          name: item.label,
          hint: item.hint,
          distinction: item.distinction,
          icon: <ResourceIcon kind="workflow" item={item} />,
          current: value?._id === item.id,
          set: ({ onChange }: Control<"workflow">) => onChange({ _id: item.id as Id<"workflows">, name: item.label, color: item.color }),
        })),
      ];
    },
  }),
  settingCategory({
    key: "model",
    label: "Models",
    alias: "m",
    icon: Cpu,
    unavailable: "The model can't be changed here",
    options: ({ cliType, cliModel, availableClis, onCliTypeChange }) => {
      // The selected runtime leads, so a name two runtimes share keeps the runtime.
      const offered = [cliType, ...CLI_TYPE_SELECTOR_ORDER.filter((slug) => slug !== cliType)].filter((slug) => offersCli(availableClis, slug));
      const runtimes = (onCliTypeChange ? offered : [cliType]).filter(isCliSelectable);
      const selected = cliModel === undefined ? undefined : splitCliModelKey(cliType, cliModel).model;
      return runtimes.flatMap((slug) => {
        // A keyed value repeats its model; the pick below keeps the key.
        const models = getCliModelOptions(slug, availableClis).filter((option) => splitCliModelKey(slug, option.value).key === undefined);
        return (getCliModelGroups(slug, models) ?? [{ label: undefined, options: models }]).flatMap((group) =>
          group.options.map((option) => ({
            id: `${slug}/${option.value}`,
            name: option.label,
            hint: CLI_TYPE_MAP[slug],
            // Two providers can offer a model of the same name.
            distinction: group.label,
            keywords: [CLI_TYPE_MAP[slug], option.value],
            icon: renderCliIcon(slug, "size-4 shrink-0"),
            current: slug === cliType && option.value === selected,
            set: (control: Control<"model">) => {
              const last = slug === control.cliType ? control.cliModel : loadRememberedNewThreadCliSelection().modelsByCliType[slug];
              // A runtime switch resets the model and effort, so it goes first.
              if (slug !== control.cliType) control.onCliTypeChange?.(slug);
              control.onCliModelChange(getCliModelOnKey(slug, option.value, last === undefined ? undefined : splitCliModelKey(slug, last).key, control.availableClis) ?? option.value);
            },
          }))
        );
      });
    },
  }),
  settingCategory({
    key: "mode",
    label: "Modes",
    icon: SlidersHorizontal,
    unavailable: "The mode can't be changed here",
    options: ({ cliType, value }) => {
      const modes = getCliModes(cliType);
      const current = modes.find((mode) => mode.value === value) ?? modes[0];
      return modes.map((mode) => ({
        id: mode.value,
        name: mode.label,
        hint: mode.description,
        icon: <mode.icon className="size-4 shrink-0" />,
        current: mode === current,
        set: ({ onChange }) => onChange(mode.value),
      }));
    },
  }),
  settingCategory({
    key: "effort",
    label: "Effort",
    icon: Gauge,
    unavailable: "The effort can't be changed here",
    options: ({ value, ...selection }) =>
      getCliEffortOptions(selection.cliType, selection).map((option) => ({
        id: option.value,
        name: option.label,
        hint: option.description,
        keywords: [option.value],
        icon: icon(Gauge),
        current: option.value === (value ?? "default"),
        set: ({ onChange }) => onChange(option.value),
      })),
  }),
];
