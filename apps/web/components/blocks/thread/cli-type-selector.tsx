"use client";

import { Fragment, useCallback, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AlertTriangle, CheckIcon, ChevronDown, Copy, Info, Star } from "lucide-react";
import { toast } from "sonner";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import {
  getAvailableCli,
  getCliEffortOptions,
  getCliLoginCommand,
  CLI_SIGNED_OUT_LABEL,
  isCliSignedOut,
  getCliModelOption,
  getCliModelOptions,
  getCliModelTooltip,
  getCliModelGroups,
  splitCliModelKey,
  getCliKeyType,
  joinCliModelKey,
  getCliProviderNotice,
  getCliTriggerLabel,
  getDefaultCliModel,
  isCliSelectable,
  renderCliIcon,
  CLI_TYPE_MAP,
  CLI_TYPE_SELECTOR_ORDER,
  DEFAULT_FALLBACK_CLI_TYPE,
  type AvailableCliInfo,
  type CliModel,
  type CliTypeSlug,
} from "@/lib/cli-runtime-ui/registry";
import { loadRememberedNewThreadCliSelection } from "@/lib/threads/remembered-new-thread-cli-models";
import {
  isSameCliFavoriteCombo,
  type CliFavoriteCombo,
  type CliFavoriteComboView,
} from "@/lib/threads/cli-favorite-combos";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface CliTypeSelectorProps {
  /** undefined = nothing selected (no check marks); the menu still scopes to the default runtime. */
  value?: CliTypeSlug;
  onChange: (value: CliTypeSlug) => void;
  cliModel?: CliModel;
  cliEffort?: string;
  availableClis?: AvailableCliInfo[];
  onCliModelChange?: (value: CliModel) => void;
  onCliEffortChange?: (value: string) => void;
  allowedCliTypes?: CliTypeSlug[];
  disabled?: boolean;
  compact?: boolean;
  /**
   * Favorite CLI+model+effort combos (OS-1208), already sanitized against
   * the runtime registry. Rendered as a "Favorites" section on the menu edge
   * nearest the trigger; when `onToggleFavoriteCombo` is provided, "Last used" and
   * favorite rows get a star toggle. Combos marked unavailable render
   * disabled (tooltip explains why) but keep their unpin star.
   */
  favoriteCombos?: CliFavoriteComboView[];
  onToggleFavoriteCombo?: (combo: CliFavoriteCombo) => void;
  /**
   * Menu items rendered above everything else, for hosts that add a
   * non-runtime choice (the Workflow lane menu's "Parallel").
   */
  leadingItems?: React.ReactNode;
  /** Menu items rendered below the runtime list (the Workflow lane menu's mode/agent/delete). */
  trailingItems?: React.ReactNode;
  /**
   * Keep the menu open when a runtime or favorite is picked — for hosts whose
   * menu is a settings surface (the Workflow lane menu). Picks inside a
   * runtime submenu always leave the menu open.
   */
  keepOpenOnSelect?: boolean;
  /** Replaces the trigger's icon + label; button behavior and chevron kept. */
  triggerContent?: React.ReactNode;
  /** Names the trigger for hosts rendered once per entity (per-lane menus). */
  triggerAriaLabel?: string;
}

/** Model lists longer than this get a filter input above them. */
const MODEL_SEARCH_THRESHOLD = 10;

export function CliTypeSelector({
  value,
  onChange,
  cliModel,
  cliEffort,
  availableClis,
  onCliModelChange,
  onCliEffortChange,
  allowedCliTypes,
  disabled = false,
  compact = false,
  favoriteCombos,
  onToggleFavoriteCombo,
  leadingItems,
  trailingItems,
  keepOpenOnSelect = false,
  triggerContent,
  triggerAriaLabel,
}: CliTypeSelectorProps) {
  const noticeIdBase = useId();
  const [open, setOpen] = useState(false);
  // Selections close the menu unless the host keeps it open as a settings surface.
  const closeOnSelect = () => {
    if (!keepOpenOnSelect) {
      setOpen(false);
    }
  };
  const preventCloseOnSelect = keepOpenOnSelect
    ? (event: Event) => event.preventDefault()
    : undefined;
  const [modelSearch, setModelSearch] = useState("");
  // Favorites and "Last used" sit on the edge nearest the trigger (OS-1899),
  // which depends on the side Radix picked: `data-side` on the content node.
  // Read it from a callback ref — Radix portals the content in a commit of its
  // own, so a mount effect runs before the node exists. Radix then resolves
  // the side asynchronously (the menu is parked off-screen until it does), so
  // watch the attribute and reorder before the paint that reveals the menu.
  const [opensUpwards, setOpensUpwards] = useState(false);
  const sideObserver = useRef<MutationObserver | null>(null);
  const trackMenuSide = useCallback((content: HTMLDivElement | null) => {
    sideObserver.current?.disconnect();
    sideObserver.current = null;
    if (!content) {
      return;
    }
    const read = () => setOpensUpwards(content.dataset.side === "top");
    read();
    sideObserver.current = new MutationObserver(() => flushSync(read));
    sideObserver.current.observe(content, { attributeFilter: ["data-side"] });
  }, []);
  // Last-used combos (OS-1200) and models per runtime, reloaded on every open
  // so sends from other composers in the same tab show up without a remount.
  const [remembered, setRemembered] = useState(loadRememberedNewThreadCliSelection);
  const rememberedCombos = remembered.combosByCliType;
  // Selection checks compare against `value` (undefined matches nothing);
  // everything that needs a concrete runtime scopes to this instead.
  const scopeCliType = value ?? DEFAULT_FALLBACK_CLI_TYPE;
  const triggerLabel = getCliTriggerLabel(scopeCliType, cliModel, availableClis);
  const selectedKey = cliModel === undefined ? undefined : splitCliModelKey(scopeCliType, cliModel).key;
  const triggerProvider = getCliProviderNotice(scopeCliType, availableClis, selectedKey)?.label;
  const triggerSignedOut = isCliSignedOut(getAvailableCli(availableClis, scopeCliType));
  const triggerTitle = [triggerLabel, triggerProvider, triggerSignedOut ? CLI_SIGNED_OUT_LABEL : undefined].filter(Boolean).join(" · ");
  // Mirror the Codex app trigger ("5.5 High"): append the effort label when
  // a non-default reasoning effort is selected.
  const triggerEffortLabel =
    cliEffort && cliEffort !== "default"
      ? getCliEffortOptions(scopeCliType, { cliModel, availableClis }).find(
          (option) => option.value === cliEffort,
        )?.label
      : undefined;

  // A runtime's key: the selected one on the active runtime, else the last one sent on it.
  const keyFor = (slug: CliTypeSlug) => {
    const model = value === slug ? cliModel : remembered.modelsByCliType[slug];
    return model === undefined ? undefined : splitCliModelKey(slug, model).key;
  };
  const keyedValueOf = (slug: CliTypeSlug, model: CliModel | undefined, key: string | undefined) =>
    getCliModelOptions(slug, availableClis).find((option) => {
      const split = splitCliModelKey(slug, option.value);
      return split.model === model && split.key === key;
    })?.value;

  const isAllowedCliType = (slug: CliTypeSlug) =>
    !allowedCliTypes || allowedCliTypes.includes(slug);
  // An older CLI leaves a runtime it doesn't know pending forever; an empty list means unknown.
  const isAdvertised = (slug: CliTypeSlug) =>
    !availableClis?.length || availableClis.some((cli) => cli.type === slug);

  // Started threads cannot switch CLI, so the selector skips the CLI-type
  // list and opens the active runtime's model/effort menu directly.
  const isLockedToCurrent =
    allowedCliTypes?.length === 1 && allowedCliTypes[0] === value;

  // Star toggle for "Last used" and favorite rows (OS-1208). Swallows pointerup
  // too: Radix clicks the row on a pointerup it saw no pointerdown for.
  const renderFavoriteStar = (combo: CliFavoriteCombo, starDisabled: boolean) => {
    if (!onToggleFavoriteCombo) {
      return null;
    }
    const favorited = (favoriteCombos ?? []).some((entry) =>
      isSameCliFavoriteCombo(entry, combo),
    );
    return (
      <span
        role="button"
        aria-label={favorited ? "Remove from favorites" : "Add to favorites"}
        className="inline-flex size-4 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onPointerUp={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (starDisabled) {
            return;
          }
          onToggleFavoriteCombo(combo);
        }}
        onKeyDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <Star className={cn("size-3.5", favorited && "fill-current")} />
      </span>
    );
  };

  // A runtime submenu is described by its notices, so keyboard entry reads them (OS-2654).
  const runtimeNoticeIds = (slug: CliTypeSlug) => ({ login: `${noticeIdBase}-${slug}-login`, provider: `${noticeIdBase}-${slug}-provider` });
  const runtimeNoticeDescription = (slug: CliTypeSlug) => [
    getCliLoginCommand(getAvailableCli(availableClis, slug)) ? runtimeNoticeIds(slug).login : undefined,
    getCliProviderNotice(slug, availableClis, value === slug ? selectedKey : undefined) ? runtimeNoticeIds(slug).provider : undefined,
  ].filter(Boolean).join(" ") || undefined;

  const renderRuntimeOptions = (slug: CliTypeSlug, itemsDisabled: boolean) => {
    const allModelOptions = getCliModelOptions(slug, availableClis);
    // Keyed values (OS-2802) are picked in the Key section, so each model is listed once.
    const keyOf = (model: CliModel) => splitCliModelKey(slug, model);
    const keyNames = [...new Set(allModelOptions.flatMap((option) => keyOf(option.value).key ?? []))];
    const modelOptions = allModelOptions.filter((option) => keyOf(option.value).key === undefined);
    const selectedModel = value === slug && cliModel !== undefined ? keyOf(cliModel) : undefined;
    const keyedValue = (model: CliModel | undefined, key: string | undefined) => keyedValueOf(slug, model, key);
    const activeKey = keyFor(slug);
    // Per-model efforts (OpenCode variants) only apply to the active
    // runtime's selected model; other runtimes see their static catalog.
    const effortOptions = getCliEffortOptions(slug, {
      cliModel: value === slug ? cliModel : undefined,
      availableClis,
    });

    // Hosted provider (OS-2105): name it, its limits, and a saved model it cannot run.
    const providerNotice = getCliProviderNotice(slug, availableClis, selectedModel?.key);
    const loginCommand = getCliLoginCommand(getAvailableCli(availableClis, slug));
    const loginSection = loginCommand ? (
      <>
        <DropdownMenuItem
          aria-label={`Copy ${loginCommand}`}
          className="cursor-pointer gap-1.5 text-xs"
          onSelect={(event) => event.preventDefault()}
          onClick={() => void navigator.clipboard?.writeText(loginCommand).then(() => toast.success("Login command copied"), () => {})}
        >
          <AlertTriangle aria-hidden className="size-3.5 text-warning" />
          <span id={runtimeNoticeIds(slug).login} className="whitespace-nowrap">
            <span className="text-warning">{CLI_SIGNED_OUT_LABEL}</span> · <code className="font-mono text-foreground">{loginCommand}</code>
          </span>
          <Copy aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    ) : null;
    const providerSection = providerNotice ? (
      <>
        <DropdownMenuLabel id={runtimeNoticeIds(slug).provider} className="text-xs">
          <span className="block">{providerNotice.label}</span>
          <span className="block font-normal text-muted-foreground">{providerNotice.limits}</span>
          {value === slug && cliModel !== undefined && !allModelOptions.some((option) => option.value === cliModel) ? (
            <span className="block font-normal text-destructive">Select a supported model to run.</span>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
      </>
    ) : null;

    // Reasoning does not close the menu, so effort + model can be picked
    // in one visit (effort applies to the model selected next).
    const renderEffortItem = (option: (typeof effortOptions)[number]) => (
      <DropdownMenuItem
        key={option.value}
        title={option.description}
        onSelect={(event) => event.preventDefault()}
        onClick={() => {
          if (itemsDisabled) {
            return;
          }
          // Only fire the type change on an actual
          // switch — it resets model/effort to defaults.
          if (value !== slug) {
            onChange(slug);
          }
          onCliEffortChange?.(option.value);
        }}
      >
        <span>{option.label}</span>
        {value === slug && (cliEffort ?? "default") === option.value && (
          <CheckIcon className="ml-auto size-4" />
        )}
      </DropdownMenuItem>
    );

    const renderModelItem = (option: (typeof modelOptions)[number]) => {
      const model = option.value;
      const modelTooltip = getCliModelTooltip(slug, model);
      return (
        <DropdownMenuItem
          key={model}
          // Picks inside a runtime's submenu leave the menu open; it closes on outside click or Escape.
          onSelect={(event) => event.preventDefault()}
          onClick={() => {
            if (itemsDisabled) {
              return;
            }
            // Only fire the type change on an actual
            // switch — it resets model/effort to defaults.
            if (value !== slug) {
              onChange(slug);
            }
            // The runtime's key stays when it has this model, else the connection runs it.
            onCliModelChange?.(keyedValue(model, activeKey) ?? model);
          }}
        >
          <div className="flex items-center gap-1.5">
            <span>{option?.label ?? model}</span>
            {modelTooltip ? (
              <TooltipExt content={modelTooltip}>
                <span
                  aria-label="Default model info"
                  className="inline-flex size-4 items-center justify-center text-muted-foreground"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onKeyDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                >
                  <Info className="size-3.5" />
                </span>
              </TooltipExt>
            ) : null}
          </div>
          {selectedModel?.model === model && (
            <CheckIcon className="ml-auto size-4" />
          )}
        </DropdownMenuItem>
      );
    };

    // Like Reasoning, a key pick keeps the menu open; a key without the selected model is disabled.
    const keySection = keyNames.length > 0 ? (
      <>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Key
        </DropdownMenuLabel>
        {[undefined, ...keyNames].map((key) => {
          // Off this runtime there is no selected model; the key applies to the runtime's default (OS-2845).
          const model = selectedModel?.model ?? getDefaultCliModel(slug, availableClis);
          // A key without that model falls back to the one Continue now would use (OS-2846).
          const fallback = model === undefined ? undefined : joinCliModelKey(slug, model, key);
          const target = keyedValue(model, key) ?? (fallback === undefined ? undefined : keyedValue(keyOf(fallback).model, key));
          const keyType = getCliKeyType(slug, availableClis, key);
          const unavailable = target === undefined ? "This key doesn't offer the selected model" : undefined;
          const description = [keyType?.title, unavailable].filter(Boolean).join(". ");
          const descriptionId = `${noticeIdBase}-${slug}-key-${key ?? ""}`;
          return (
            <DropdownMenuItem
              key={key ?? ""}
              role="menuitemradio"
              aria-checked={selectedModel !== undefined && selectedModel.key === key}
              aria-label={`${key ?? "Default"} key`}
              aria-describedby={description ? descriptionId : undefined}
              disabled={itemsDisabled || target === undefined}
              title={unavailable}
              onSelect={(event) => event.preventDefault()}
              onClick={() => {
                if (itemsDisabled || target === undefined) {
                  return;
                }
                if (value !== slug) {
                  onChange(slug);
                }
                onCliModelChange?.(target);
              }}
            >
              {keyType && (
                <span title={keyType.title} className="flex shrink-0">
                  <keyType.icon className="size-4" />
                </span>
              )}
              <span className="truncate">{key ?? "Default"}</span>
              {description && <span id={descriptionId} className="sr-only">{description}</span>}
              {selectedModel && selectedModel.key === key && (
                <CheckIcon className="ml-auto size-4" />
              )}
            </DropdownMenuItem>
          );
        })}
      </>
    ) : null;

    // Last-used model+effort combos (OS-1200): rendered at the top level of
    // the runtime submenu (never inside provider groups), newest first, on the
    // edge nearest the trigger (OS-1899).
    // A combo shows its model without the key and runs on the selected key, like a model pick (OS-2802).
    const combos = [
      ...new Map(
        (rememberedCombos[slug] ?? []).map((combo) => {
          const cliModel = keyOf(combo.cliModel).model;
          return [`${cliModel}::${combo.cliEffort ?? "default"}`, { ...combo, cliModel }];
        }),
      ).values(),
    ];
    const lastUsedSection =
      combos.length > 0 ? (
        <>
          {opensUpwards ? <DropdownMenuSeparator /> : null}
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            Last used
          </DropdownMenuLabel>
          {combos.map((combo) => {
            const comboEffort = combo.cliEffort ?? "default";
            const modelLabel =
              getCliModelOption(slug, combo.cliModel, availableClis)?.label ??
              combo.cliModel;
            const effortLabel =
              comboEffort !== "default"
                ? getCliEffortOptions(slug, {
                    cliModel: combo.cliModel,
                    availableClis,
                  }).find((option) => option.value === comboEffort)?.label
                : undefined;
            const comboSelected =
              selectedModel?.model === combo.cliModel &&
              (cliEffort ?? "default") === comboEffort;
            return (
              <DropdownMenuItem
                key={`${combo.cliModel}::${comboEffort}`}
                onSelect={(event) => event.preventDefault()}
                onClick={() => {
                  if (itemsDisabled) {
                    return;
                  }
                  if (value !== slug) {
                    onChange(slug);
                  }
                  onCliModelChange?.(keyedValue(combo.cliModel, activeKey) ?? combo.cliModel);
                  onCliEffortChange?.(comboEffort);
                }}
              >
                <span className="flex min-w-0" title={effortLabel ? `${modelLabel} ${effortLabel}` : modelLabel}>
                  <span className="truncate">{modelLabel}</span>
                  {effortLabel ? (
                    <span className="ml-1 shrink-0 text-muted-foreground">
                      {effortLabel}
                    </span>
                  ) : null}
                </span>
                <span className="ml-auto flex items-center gap-1">
                  {comboSelected && <CheckIcon className="size-4" />}
                  {renderFavoriteStar(
                    {
                      cliType: slug,
                      cliModel: combo.cliModel,
                      cliEffort: combo.cliEffort,
                    },
                    itemsDisabled,
                  )}
                </span>
              </DropdownMenuItem>
            );
          })}
          {opensUpwards ? null : <DropdownMenuSeparator />}
        </>
      ) : null;
    const lastUsedAbove = opensUpwards ? null : lastUsedSection;
    const lastUsedBelow = opensUpwards ? lastUsedSection : null;

    // Long catalogs (OpenCode advertises every connected provider's models)
    // get a filter input; a non-empty query flattens the list to matches.
    const searchable = modelOptions.length > MODEL_SEARCH_THRESHOLD;
    const searchQuery = modelSearch.trim().toLowerCase();
    // Known issue (OS-1139): Radix DropdownMenu owns focus — items grab it on hover and the
    // content grabs it between items — so typing without first clicking the input hits the menu
    // typeahead instead of this field. Failed workarounds are catalogued in OS-1139; do not
    // retry them. The proper fix is the cmdk Command pattern for the searchable surface.
    const searchInput = searchable ? (
      <DropdownSearchInput
        // Keyed: the field moves when the list flattens to matches, and a remount drops focus.
        key="model-search"
        value={modelSearch}
        placeholder="Search models…"
        // Match DropdownMenuItem rows: menu already pads p-1, rows are h-7 with px-1.5; pb-1 spaces the first row.
        wrapperClassName="p-0 pb-1"
        className="h-7 *:data-[slot=input-group-addon]:pl-1.5"
        onChange={(event) => setModelSearch(event.target.value)}
        onKeyDown={(event) => {
          // Keep typing out of the menu's typeahead; Escape still
          // closes, and arrow keys hand focus to the result list.
          if (
            event.key !== "Escape" &&
            event.key !== "ArrowDown" &&
            event.key !== "ArrowUp"
          ) {
            event.stopPropagation();
          }
        }}
      />
    ) : null;

    if (searchable && searchQuery.length > 0) {
      const matches = modelOptions.filter((option) =>
        `${option.label} ${option.value}`.toLowerCase().includes(searchQuery),
      );
      return (
        <>
          {searchInput}
          {matches.length > 0 ? (
            matches.map(renderModelItem)
          ) : (
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              No models match
            </DropdownMenuLabel>
          )}
        </>
      );
    }

    const modelGroups = getCliModelGroups(slug, modelOptions);
    if (modelGroups) {
      // Provider submenus: icon + provider name on the trigger; inside, the group's Reasoning
      // section above its models. Unlabeled groups (the machine-default slot) render as plain
      // rows. Runtimes whose groups carry no reasoning of their own keep the selected-model
      // Reasoning section on top.
      const groupsHaveEfforts = modelGroups.some(
        (group) => (group.effortOptions?.length ?? 0) > 0,
      );
      return (
        <>
          {loginSection}
          {providerSection}
          {lastUsedAbove}
          {searchInput}
          {!groupsHaveEfforts && effortOptions.length > 0 ? (
            <>
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Reasoning
              </DropdownMenuLabel>
              {effortOptions.map(renderEffortItem)}
              <DropdownMenuSeparator />
            </>
          ) : null}
          {modelGroups.map((group) => {
            if (!group.label) {
              return (
                <Fragment key={group.key}>
                  {group.options.map(renderModelItem)}
                </Fragment>
              );
            }
            const groupSelected =
              value === slug &&
              group.options.some((option) => option.value === cliModel);
            return (
              <DropdownMenuSub key={group.key}>
                <DropdownMenuSubTrigger
                  disabled={itemsDisabled}
                  className={cn(groupSelected && "bg-accent/50")}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {group.icon ? <group.icon className="size-4" /> : null}
                      <span>{group.label}</span>
                    </div>
                    {groupSelected && <CheckIcon className="size-4" />}
                  </div>
                </DropdownMenuSubTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuSubContent className="max-h-[70vh] w-56 overflow-y-auto">
                    {group.effortOptions && group.effortOptions.length > 0 ? (
                      <>
                        <DropdownMenuLabel className="text-xs text-muted-foreground">
                          Reasoning
                        </DropdownMenuLabel>
                        {group.effortOptions.map(renderEffortItem)}
                        <DropdownMenuSeparator />
                      </>
                    ) : null}
                    {group.options.map(renderModelItem)}
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              </DropdownMenuSub>
            );
          })}
          {lastUsedBelow}
        </>
      );
    }

    return (
      <>
        {loginSection}
        {providerSection}
        {lastUsedAbove}
        {effortOptions.length > 0 ? (
          <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Reasoning
            </DropdownMenuLabel>
            {effortOptions.map(renderEffortItem)}
            {modelOptions.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  Model
                </DropdownMenuLabel>
              </>
            ) : null}
          </>
        ) : null}
        {searchInput}
        {modelOptions.map(renderModelItem)}
        {keySection}
        {lastUsedBelow}
      </>
    );
  };

  const lockedRuntimeHasOptions =
    getCliModelOptions(scopeCliType, availableClis).length > 0 ||
    getCliEffortOptions(scopeCliType, { cliModel, availableClis }).length > 0;

  // Favorites (OS-1208): cross-runtime CLI+model+effort combos pinned to the
  // menu edge nearest the trigger (OS-1899). One click applies all three and
  // closes. Locked threads only see favorites for the runtime they are locked
  // to.
  // Unavailable combos fall back to the raw model value so the user can
  // still tell which combo the stale row was.
  const favoriteModelLabel = (combo: CliFavoriteComboView) =>
    getCliModelOption(combo.cliType, combo.cliModel, availableClis)?.label ??
    combo.cliModel;
  // Grouped by runtime (selector order), then by model label (OS-1919); the
  // sort is stable, so effort variants of one model keep their pinned order.
  const visibleFavorites = (favoriteCombos ?? [])
    .filter(
      (combo) =>
        isAllowedCliType(combo.cliType) && isCliSelectable(combo.cliType),
    )
    .sort(
      (a, b) =>
        CLI_TYPE_SELECTOR_ORDER.indexOf(a.cliType) -
          CLI_TYPE_SELECTOR_ORDER.indexOf(b.cliType) ||
        favoriteModelLabel(a).localeCompare(favoriteModelLabel(b)),
    );
  const favoritesSection =
    visibleFavorites.length > 0 ? (
      <>
        {opensUpwards ? <DropdownMenuSeparator /> : null}
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Favorites
        </DropdownMenuLabel>
        {visibleFavorites.map((combo) => {
          const comboEffort = combo.cliEffort ?? "default";
          const modelLabel = favoriteModelLabel(combo);
          const effortLabel =
            comboEffort !== "default"
              ? (getCliEffortOptions(combo.cliType, {
                  cliModel: combo.cliModel,
                  availableClis,
                }).find((option) => option.value === comboEffort)?.label ??
                comboEffort)
              : undefined;
          // Favorites store no key (OS-2802): they match, and run on, the runtime's key.
          const comboModel = splitCliModelKey(combo.cliType, combo.cliModel).model;
          const comboSelected =
            value === combo.cliType &&
            cliModel !== undefined &&
            splitCliModelKey(combo.cliType, cliModel).model === comboModel &&
            (cliEffort ?? "default") === comboEffort;
          // Unavailable favorites (model dropped from the registry) render
          // disabled but keep the star, so the list never grows stale rows
          // the user can't get rid of. Not Radix `disabled` — that would
          // swallow pointer events on the unpin star too.
          const unavailable = !combo.isAvailable;
          return (
            <DropdownMenuItem
              key={`${combo.cliType}::${combo.cliModel}::${comboEffort}`}
              aria-disabled={unavailable}
              title={
                unavailable
                  ? `${modelLabel} is no longer available for ${CLI_TYPE_MAP[combo.cliType]}. Unpin it with the star.`
                  : undefined
              }
              className={cn(unavailable && "text-muted-foreground opacity-60")}
              onSelect={preventCloseOnSelect}
              onClick={() => {
                if (disabled || unavailable) {
                  return;
                }
                // Only fire the type change on an actual
                // switch — it resets model/effort to defaults.
                if (value !== combo.cliType) {
                  onChange(combo.cliType);
                }
                onCliModelChange?.(keyedValueOf(combo.cliType, comboModel, keyFor(combo.cliType)) ?? combo.cliModel);
                onCliEffortChange?.(comboEffort);
                closeOnSelect();
              }}
            >
              <div className="flex w-full items-center gap-2">
                {renderCliIcon(combo.cliType, "size-4")}
                <span className="flex min-w-0" title={effortLabel ? `${modelLabel} ${effortLabel}` : modelLabel}>
                  <span className="truncate">{modelLabel}</span>
                  {effortLabel ? (
                    <span className="ml-1 shrink-0 text-muted-foreground">
                      {effortLabel}
                    </span>
                  ) : null}
                </span>
                <span className="ml-auto flex items-center gap-1">
                  {comboSelected && <CheckIcon className="size-4" />}
                  {renderFavoriteStar(combo, disabled)}
                </span>
              </div>
            </DropdownMenuItem>
          );
        })}
        {opensUpwards ? null : <DropdownMenuSeparator />}
      </>
    ) : null;

  return (
    <DropdownMenu
      // Non-modal like the other composer selectors: a modal menu sets
      // pointer-events:none on body, which breaks tap-outside dismissal and
      // hit-testing when the composer is hosted inside a vaul drawer.
      modal={false}
      open={open}
      onOpenChange={(nextOpen) => {
        if (disabled || (isLockedToCurrent && !lockedRuntimeHasOptions)) return;
        setOpen(nextOpen);
        if (nextOpen) {
          setRemembered(loadRememberedNewThreadCliSelection());
        } else {
          setModelSearch("");
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className={cn(
            "min-w-0 shrink",
            compact ? "gap-1 px-2" : "gap-2",
            !disabled && "cursor-pointer",
            disabled && "cursor-default text-muted-foreground/80"
          )}
          aria-disabled={disabled}
          aria-label={triggerAriaLabel}
          title={triggerContent ? undefined : triggerTitle}
        >
          {triggerContent ?? (
            <>
              <span className="relative inline-flex shrink-0">
                {renderCliIcon(scopeCliType, "size-4")}
                {triggerSignedOut ? (
                  <span aria-hidden className="absolute -right-1 -top-1 size-2 rounded-full bg-warning ring-2 ring-background" />
                ) : null}
              </span>
              {compact ? (
                <span className="sr-only">{triggerLabel}{triggerSignedOut ? " (not logged in)" : null}</span>
              ) : (
                <span className="min-w-0 truncate">
                  {triggerLabel}
                  {triggerSignedOut ? <span className="sr-only"> (not logged in)</span> : null}
                  {triggerEffortLabel ? (
                    <span className="ml-1 text-muted-foreground">
                      {triggerEffortLabel}
                    </span>
                  ) : null}
                </span>
              )}
            </>
          )}
          <ChevronDown className="size-3 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={trackMenuSide}
        align="start"
        className="max-h-[70vh] w-56 overflow-y-auto"
      >
        {leadingItems}
        {opensUpwards ? null : favoritesSection}
        {isLockedToCurrent
          ? renderRuntimeOptions(scopeCliType, disabled || !isCliSelectable(scopeCliType))
          : CLI_TYPE_SELECTOR_ORDER.map((slug) => {
              const name = CLI_TYPE_MAP[slug];
              const modelOptions = getCliModelOptions(slug, availableClis);
              const effortOptions = getCliEffortOptions(slug, {
                cliModel: value === slug ? cliModel : undefined,
                availableClis,
              });
              const isLocked = !isAllowedCliType(slug);
              const isDisabled = !isCliSelectable(slug) || isLocked || !isAdvertised(slug);
              const signedOut = getCliLoginCommand(getAvailableCli(availableClis, slug)) !== undefined;

              if (modelOptions.length > 0 || effortOptions.length > 0) {
                return (
                  <DropdownMenuSub key={slug}>
                    <DropdownMenuSubTrigger
                      disabled={disabled || isDisabled}
                      className={cn(value === slug && "bg-accent/50")}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {renderCliIcon(slug, "size-4")}
                          <span>{name}</span>
                        </div>
                        {value === slug && <CheckIcon className="size-4" />}
                      </div>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuPortal>
                      <DropdownMenuSubContent
                        aria-describedby={runtimeNoticeDescription(slug)}
                        collisionPadding={8}
                        // The login line sets its own width (OS-2654).
                        className={cn("max-h-[70vh] overflow-y-auto", signedOut ? "w-max min-w-56" : "w-56")}
                      >
                        {renderRuntimeOptions(slug, disabled || isDisabled)}
                      </DropdownMenuSubContent>
                    </DropdownMenuPortal>
                  </DropdownMenuSub>
                );
              }

              return (
                <DropdownMenuItem
                  key={slug}
                  disabled={disabled || isDisabled}
                  onSelect={preventCloseOnSelect}
                  onClick={() => {
                    if (disabled || isDisabled) {
                      return;
                    }
                    onChange(slug);
                    closeOnSelect();
                  }}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {renderCliIcon(slug, "size-4")}
                      <span>{name}</span>
                    </div>
                    {value === slug && <CheckIcon className="size-4" />}
                  </div>
                </DropdownMenuItem>
              );
            })}
        {opensUpwards ? favoritesSection : null}
        {trailingItems}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
