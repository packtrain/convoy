import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { cn } from "@/lib/utils";
import { Command as CommandPrimitive } from "cmdk";
import { Slot } from "radix-ui";
import { createContext, useContext, useState, type ComponentProps, type ComponentPropsWithoutRef } from "react";

/** Set on mobile, where the menu opens as a bottom sheet instead (OS-2952). */
const SheetContext = createContext<{ open: boolean; setOpen: (open: boolean) => void } | null>(null);

export type ModelSelectorDropdownProps = ComponentPropsWithoutRef<
  typeof DropdownMenu
>;

export const ModelSelectorDropdown = ({ open, defaultOpen, onOpenChange, children, ...props }: ModelSelectorDropdownProps) => {
  const isMobile = useIsMobile();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  if (!isMobile) {
    return <DropdownMenu open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} {...props}>{children}</DropdownMenu>;
  }
  const setOpen = (next: boolean) => {
    if (open === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  return <SheetContext.Provider value={{ open: open ?? uncontrolledOpen, setOpen }}>{children}</SheetContext.Provider>;
};

export type ModelSelectorDropdownTriggerProps = ComponentPropsWithoutRef<
  typeof DropdownMenuTrigger
>;

export const ModelSelectorDropdownTrigger = ({ asChild, ...props }: ModelSelectorDropdownTriggerProps) => {
  const sheet = useContext(SheetContext);
  if (!sheet) {
    return <DropdownMenuTrigger asChild={asChild} {...props} />;
  }
  const Comp = asChild ? Slot.Root : "button";
  return <Comp aria-haspopup="dialog" aria-expanded={sheet.open} {...props} onClick={(event) => { props.onClick?.(event); sheet.setOpen(true); }} />;
};

export type ModelSelectorDropdownContentProps = Omit<
  ComponentPropsWithoutRef<typeof DropdownMenuContent>,
  "key"
> & {
  /** Value of the CommandItem to highlight initially (passed to cmdk's Command) */
  defaultHighlight?: string;
  /**
   * Remount key for the inner Command (resets cmdk search/highlight state,
   * e.g. between in-place pages) without remounting the Radix content —
   * remounting the content itself dismisses the open menu.
   */
  commandKey?: string;
  /** Accessible name of the mobile sheet. */
  sheetTitle?: string;
  /** False when the caller filters and orders the items itself. */
  shouldFilter?: boolean;
};

export const ModelSelectorDropdownContent = ({
  className,
  children,
  defaultHighlight,
  commandKey,
  sheetTitle = "Select an option",
  shouldFilter,
  ...props
}: ModelSelectorDropdownContentProps) => {
  const sheet = useContext(SheetContext);
  if (sheet) {
    return (
      <MobileSheet open={sheet.open} onClose={() => sheet.setOpen(false)} title={sheetTitle} description={sheetTitle}>
        <Command
          key={commandKey}
          // Touch-sized rows; the sheet scrolls, so the list drops its own cap.
          className="bg-transparent p-2 **:data-[slot=command-input-wrapper]:h-auto **:data-[slot=command-item]:py-2.5 **:data-[slot=command-list]:max-h-none"
          value={defaultHighlight}
          shouldFilter={shouldFilter}
        >
          {children}
        </Command>
      </MobileSheet>
    );
  }
  return (
    <DropdownMenuContent
      className={cn("w-[320px] p-0", className)}
      align="start"
      {...props}
    >
      <Command
        key={commandKey}
        className="**:data-[slot=command-input-wrapper]:h-auto"
        value={defaultHighlight}
        shouldFilter={shouldFilter}
      >
        {children}
      </Command>
    </DropdownMenuContent>
  );
};

export type ModelSelectorDropdownInputProps = Omit<
  ComponentPropsWithoutRef<typeof CommandPrimitive.Input>,
  "key"
>;

/** The flat search row the status dropdown uses, with a clear button. */
export const ModelSelectorDropdownInput = ({ onKeyDown, ...props }: ModelSelectorDropdownInputProps) => {
  const sheet = useContext(SheetContext);
  return (
    <DropdownSearchInput
      mode="command"
      showClearButton={Boolean(props.value)}
      onClear={() => props.onValueChange?.("")}
      // Not on touch, where it would raise the keyboard.
      autoFocus={!sheet && typeof window !== "undefined" && !window.matchMedia?.("(pointer: coarse)").matches}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        // The menu would cancel Tab, which reaches the action below the list.
        if (event.key === "Tab") event.stopPropagation();
      }}
      {...props}
    />
  );
};

/** The button below the list, under a divider from edge to edge. */
export const ModelSelectorDropdownAction = ({ className, ...props }: ComponentProps<typeof Button>) => {
  const sheet = useContext(SheetContext);
  return (
    // The negative margin cancels the Command's padding, which the sheet doubles.
    <div className={cn("mt-1 border-t border-border pt-1", sheet ? "-mx-2 px-3" : "-mx-1 px-2")}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={cn("w-full cursor-pointer justify-start gap-2 px-2 text-muted-foreground max-md:min-h-10", className)}
        // cmdk would take Enter for the highlighted row.
        onKeyDown={(event) => event.stopPropagation()}
        {...props}
      />
    </div>
  );
};

export type ModelSelectorDropdownListProps = Omit<
  ComponentPropsWithoutRef<typeof CommandList>,
  "key"
>;

export const ModelSelectorDropdownList = (
  props: ModelSelectorDropdownListProps
) => <CommandList {...props} />;

export type ModelSelectorDropdownEmptyProps = Omit<
  ComponentPropsWithoutRef<typeof CommandEmpty>,
  "key"
>;

export const ModelSelectorDropdownEmpty = (
  props: ModelSelectorDropdownEmptyProps
) => <CommandEmpty {...props} />;

export type ModelSelectorDropdownGroupProps = Omit<
  ComponentPropsWithoutRef<typeof CommandGroup>,
  "key"
>;

export const ModelSelectorDropdownGroup = (
  props: ModelSelectorDropdownGroupProps
) => <CommandGroup {...props} />;

export type ModelSelectorDropdownItemProps = Omit<
  ComponentProps<typeof CommandItem>,
  "key"
>;

export const ModelSelectorDropdownItem = (
  props: ModelSelectorDropdownItemProps
) => <CommandItem {...props} />;

export type ModelSelectorDropdownSeparatorProps = Omit<
  ComponentPropsWithoutRef<typeof CommandSeparator>,
  "key"
>;

export const ModelSelectorDropdownSeparator = (
  props: ModelSelectorDropdownSeparatorProps
) => <CommandSeparator {...props} />;

export type ModelSelectorDropdownLogoProps = Omit<
  ComponentPropsWithoutRef<"img">,
  "src" | "alt"
> & {
  provider:
    | "moonshotai-cn"
    | "lucidquery"
    | "moonshotai"
    | "zai-coding-plan"
    | "alibaba"
    | "xai"
    | "vultr"
    | "nvidia"
    | "upstage"
    | "groq"
    | "github-copilot"
    | "mistral"
    | "vercel"
    | "nebius"
    | "deepseek"
    | "alibaba-cn"
    | "google-vertex-anthropic"
    | "venice"
    | "chutes"
    | "cortecs"
    | "github-models"
    | "togetherai"
    | "azure"
    | "baseten"
    | "huggingface"
    | "opencode"
    | "fastrouter"
    | "google"
    | "google-vertex"
    | "cloudflare-workers-ai"
    | "inception"
    | "wandb"
    | "openai"
    | "zhipuai-coding-plan"
    | "perplexity"
    | "openrouter"
    | "zenmux"
    | "v0"
    | "iflowcn"
    | "synthetic"
    | "deepinfra"
    | "zhipuai"
    | "submodel"
    | "zai"
    | "inference"
    | "requesty"
    | "morph"
    | "lmstudio"
    | "anthropic"
    | "aihubmix"
    | "fireworks-ai"
    | "modelscope"
    | "llama"
    | "scaleway"
    | "amazon-bedrock"
    | "cerebras"
    | (string & {});
};

export const ModelSelectorDropdownLogo = ({
  provider,
  className,
  ...props
}: ModelSelectorDropdownLogoProps) => (
  <img
    {...props}
    alt={`${provider} logo`}
    className={cn("size-3 dark:invert", className)}
    height={12}
    src={`https://models.dev/logos/${provider}.svg`}
    width={12}
  />
);

export type ModelSelectorDropdownNameProps = ComponentPropsWithoutRef<"span">;

export const ModelSelectorDropdownName = ({
  className,
  ...props
}: ModelSelectorDropdownNameProps) => (
  <span className={cn("flex-1 truncate text-left", className)} {...props} />
);
