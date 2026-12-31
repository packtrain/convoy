"use client";

import { Button } from "@/components/ui/button";
import {
  ButtonGroup,
  ButtonGroupText,
} from "@/components/ui/button-group";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { CopyableTable } from "@/components/blocks/table-copy";
import { taskLinkComponents } from "@/components/blocks/task-links";
import { createMarkdownCodePlugin } from "@/lib/code-highlighting/markdown-code-plugin";
import { isMermaidLanguage } from "@/lib/editor/code-block-languages";
import { useCodeTheme } from "@/lib/threads/hooks/use-diff-theme";
import { cn } from "@/lib/utils";
import { cjk } from "@streamdown/cjk";
import type { createCodePlugin } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import type { UIMessage } from "ai";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useTheme } from "next-themes";
import type { ComponentProps, HTMLAttributes, ReactElement } from "react";
import { createContext, memo, useContext, useEffect, useMemo, useState } from "react";
import { defaultRehypePlugins, defaultRemarkPlugins, Streamdown, type StreamdownProps } from "streamdown";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage["role"];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full flex-col gap-2",
      from === "user" ? "is-user ml-auto justify-end" : "is-assistant",
      className
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      "is-user:dark flex w-full min-w-0 max-w-full flex-col gap-2 overflow-hidden text-sm",
      "group-[.is-user]:w-fit",
      "group-[.is-user]:ml-auto group-[.is-user]:rounded-lg group-[.is-user]:bg-secondary group-[.is-user]:px-4 group-[.is-user]:py-3 group-[.is-user]:text-foreground",
      "group-[.is-assistant]:text-foreground",
      className
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({
  className,
  children,
  ...props
}: MessageActionsProps) => (
  <div className={cn("flex items-center gap-1", className)} {...props}>
    {children}
  </div>
);

export type MessageActionProps = ComponentProps<typeof Button> & {
  tooltip?: string;
  label?: string;
};

export const MessageAction = ({
  tooltip,
  children,
  label,
  variant = "ghost",
  size = "icon-sm",
  ...props
}: MessageActionProps) => {
  const button = (
    <Button size={size} type="button" variant={variant} {...props}>
      {children}
      <span className="sr-only">{label || tooltip}</span>
    </Button>
  );

  if (tooltip) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>
            <p>{tooltip}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return button;
};

interface MessageBranchContextType {
  currentBranch: number;
  totalBranches: number;
  goToPrevious: () => void;
  goToNext: () => void;
  branches: ReactElement[];
  setBranches: (branches: ReactElement[]) => void;
}

const MessageBranchContext = createContext<MessageBranchContextType | null>(
  null
);

const useMessageBranch = () => {
  const context = useContext(MessageBranchContext);

  if (!context) {
    throw new Error(
      "MessageBranch components must be used within MessageBranch"
    );
  }

  return context;
};

export type MessageBranchProps = HTMLAttributes<HTMLDivElement> & {
  defaultBranch?: number;
  onBranchChange?: (branchIndex: number) => void;
};

export const MessageBranch = ({
  defaultBranch = 0,
  onBranchChange,
  className,
  ...props
}: MessageBranchProps) => {
  const [currentBranch, setCurrentBranch] = useState(defaultBranch);
  const [branches, setBranches] = useState<ReactElement[]>([]);

  const handleBranchChange = (newBranch: number) => {
    setCurrentBranch(newBranch);
    onBranchChange?.(newBranch);
  };

  const goToPrevious = () => {
    const newBranch =
      currentBranch > 0 ? currentBranch - 1 : branches.length - 1;
    handleBranchChange(newBranch);
  };

  const goToNext = () => {
    const newBranch =
      currentBranch < branches.length - 1 ? currentBranch + 1 : 0;
    handleBranchChange(newBranch);
  };

  const contextValue: MessageBranchContextType = {
    currentBranch,
    totalBranches: branches.length,
    goToPrevious,
    goToNext,
    branches,
    setBranches,
  };

  return (
    <MessageBranchContext.Provider value={contextValue}>
      <div
        className={cn("grid w-full gap-2 [&>div]:pb-0", className)}
        {...props}
      />
    </MessageBranchContext.Provider>
  );
};

export type MessageBranchContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageBranchContent = ({
  children,
  ...props
}: MessageBranchContentProps) => {
  const { currentBranch, setBranches, branches } = useMessageBranch();
  const childrenArray = Array.isArray(children) ? children : [children];

  // Use useEffect to update branches when they change
  useEffect(() => {
    if (branches.length !== childrenArray.length) {
      setBranches(childrenArray);
    }
  }, [childrenArray, branches, setBranches]);

  return childrenArray.map((branch, index) => (
    <div
      className={cn(
        "grid gap-2 overflow-hidden [&>div]:pb-0",
        index === currentBranch ? "block" : "hidden"
      )}
      key={branch.key}
      {...props}
    >
      {branch}
    </div>
  ));
};

export type MessageBranchSelectorProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage["role"];
};

export const MessageBranchSelector = ({
  className,
  from,
  ...props
}: MessageBranchSelectorProps) => {
  const { totalBranches } = useMessageBranch();

  // Don't render if there's only one branch
  if (totalBranches <= 1) {
    return null;
  }

  return (
    <ButtonGroup
      className="[&>*:not(:first-child)]:rounded-l-md [&>*:not(:last-child)]:rounded-r-md"
      orientation="horizontal"
      {...props}
    />
  );
};

export type MessageBranchPreviousProps = ComponentProps<typeof Button>;

export const MessageBranchPrevious = ({
  children,
  ...props
}: MessageBranchPreviousProps) => {
  const { goToPrevious, totalBranches } = useMessageBranch();

  return (
    <Button
      aria-label="Previous branch"
      disabled={totalBranches <= 1}
      onClick={goToPrevious}
      size="icon-sm"
      type="button"
      variant="ghost"
      {...props}
    >
      {children ?? <ChevronLeftIcon size={14} />}
    </Button>
  );
};

export type MessageBranchNextProps = ComponentProps<typeof Button>;

export const MessageBranchNext = ({
  children,
  ...props
}: MessageBranchNextProps) => {
  const { goToNext, totalBranches } = useMessageBranch();

  return (
    <Button
      aria-label="Next branch"
      disabled={totalBranches <= 1}
      onClick={goToNext}
      size="icon-sm"
      type="button"
      variant="ghost"
      {...props}
    >
      {children ?? <ChevronRightIcon size={14} />}
    </Button>
  );
};

export type MessageBranchPageProps = HTMLAttributes<HTMLDivElement>;

export const MessageBranchPage = ({
  className,
  ...props
}: MessageBranchPageProps) => {
  const { currentBranch, totalBranches } = useMessageBranch();

  return (
    <ButtonGroupText
      className={cn(
        "border-none bg-transparent text-muted-foreground shadow-none",
        className
      )}
      {...props}
    >
      {currentBranch + 1} of {totalBranches}
    </ButtonGroupText>
  );
};

const markdownComponents: NonNullable<StreamdownProps["components"]> = {
  ...taskLinkComponents,
  table: ({ children, className }) => <CopyableTable className={className}>{children}</CopyableTable>,
  thead: ({ children, className }) => (
    <thead className={cn("border-b border-border bg-muted/60", className)}>
      {children}
    </thead>
  ),
  tbody: ({ children, className }) => (
    <tbody className={cn("divide-y divide-border bg-background", className)}>
      {children}
    </tbody>
  ),
  tr: ({ children, className }) => (
    <tr className={className}>{children}</tr>
  ),
};

/** Streamed words cascade over one CLI flush window (500ms). Spec: cli-sdk-integration.md. */
const streamAnimation = { duration: 250, easing: "ease-out", maxBacklogMs: 500 } as const;

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

type CodePluginThemes = NonNullable<
  NonNullable<Parameters<typeof createCodePlugin>[0]>["themes"]
>;
type StreamdownPlugins = NonNullable<StreamdownProps["plugins"]>;

const codePluginCache = new Map<string, ReturnType<typeof createCodePlugin>>();

function getCachedCodePlugin(light: CodePluginThemes[0], dark: CodePluginThemes[1]) {
  const key = `${String(light)}:${String(dark)}`;
  let plugin = codePluginCache.get(key);
  if (!plugin) {
    plugin = createMarkdownCodePlugin([light, dark]);
    codePluginCache.set(key, plugin);
  }
  return plugin;
}

const CJK_REGEX =
  /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
const MATH_REGEX = /\$\$|\\\(|\\\[/;

type MdastNode = { type: string; lang?: string | null; children?: MdastNode[] };

/** Streamdown draws only a lowercase `mermaid` fence. The tree, not the text: a fence quoted in a code block keeps its case. */
function lowercaseMermaidFences(node: MdastNode) {
  if (node.type === "code" && isMermaidLanguage(node.lang)) node.lang = "mermaid";
  node.children?.forEach(lowercaseMermaidFences);
}
const mermaidFencePlugin = () => lowercaseMermaidFences;
// Keep Streamdown's URL checks and plugin order. Rejected links keep only their labels.
const messageRehypePlugins: NonNullable<StreamdownProps["rehypePlugins"]> = Object.values(defaultRehypePlugins).map(
  (plugin) => {
    if (plugin !== defaultRehypePlugins.harden || !Array.isArray(plugin)) return plugin;
    const [harden, options] = plugin;
    return [harden, { ...options, linkBlockPolicy: "text-only" }];
  }
);

const defaultMessageRemarkPlugins = Object.values(defaultRemarkPlugins);

/** Only attach heavy Streamdown plugins when the markdown actually contains their markers (OS-3193). */
function selectStreamdownPlugins(
  text: string | undefined,
  lightTheme: CodePluginThemes[0],
  darkTheme: CodePluginThemes[1]
): StreamdownPlugins | undefined {
  if (!text) return undefined;
  const hasFence = text.includes("```") || text.includes("~~~");
  const hasMermaid = hasFence && /mermaid/i.test(text);
  const hasMath = MATH_REGEX.test(text);
  const hasCjk = CJK_REGEX.test(text);
  if (!hasFence && !hasMermaid && !hasMath && !hasCjk) {
    return undefined;
  }
  return {
    ...(hasFence
      ? {
          // Streamdown and @streamdown/code currently resolve different Shiki type versions.
          code: getCachedCodePlugin(lightTheme, darkTheme) as StreamdownPlugins["code"],
        }
      : {}),
    ...(hasMermaid ? { mermaid } : {}),
    ...(hasMath ? { math } : {}),
    ...(hasCjk ? { cjk } : {}),
  };
}

export const MessageResponse = memo(
  ({ className, components, remarkPlugins = defaultMessageRemarkPlugins, ...props }: MessageResponseProps) => {
    const { markdown: codeThemes } = useCodeTheme();
    const { resolvedTheme } = useTheme();
    // mermaid.initialize is global; an explicit theme keeps the artifact editor's from leaking in.
    const mermaidOptions = useMemo(
      () => ({ config: { theme: resolvedTheme === "light" ? "neutral" : "dark" } }) as const,
      [resolvedTheme]
    );
    type StreamdownShikiTheme = NonNullable<MessageResponseProps["shikiTheme"]>;

    // Preset names are Shiki-bundled (diff-theme-prefs.test.ts checks it).
    const shikiTheme = useMemo(
      () => [codeThemes[0], codeThemes[1]] as StreamdownShikiTheme,
      [codeThemes]
    );
    const allRemarkPlugins = useMemo(() => [...remarkPlugins, mermaidFencePlugin], [remarkPlugins]);
    const text = typeof props.children === "string" ? props.children : undefined;
    const plugins = useMemo(
      () =>
        selectStreamdownPlugins(
          text,
          codeThemes[0] as CodePluginThemes[0],
          codeThemes[1] as CodePluginThemes[1]
        ),
      [text, codeThemes]
    );

    return (
      <Streamdown
        className={cn(
          "size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
          "**:data-[streamdown='code-block']:my-3 **:data-[streamdown='code-block']:rounded-lg **:data-[streamdown='code-block']:bg-background",
          "**:data-[streamdown='code-block']:gap-0 **:data-[streamdown='code-block']:p-0 **:data-[streamdown='code-block']:overflow-hidden",
          "**:data-[streamdown='code-block-header']:bg-muted/60 **:data-[streamdown='code-block-header']:px-3 **:data-[streamdown='code-block-header']:h-10",
          "[&_[data-streamdown='code-block-header']_span]:ml-0 [&_[data-streamdown='code-block-header']_span]:leading-none",
          // Streamdown 2.8 boxes the block buttons; drop the box so they sit flat, as in 2.1.
          "[&_[data-streamdown$='-block-actions']]:border-0 [&_[data-streamdown$='-block-actions']]:bg-transparent! [&_[data-streamdown$='-block-actions']]:p-0 [&_[data-streamdown$='-block-actions']]:backdrop-blur-none!",
          // Mermaid as in 2.1: one bordered box, no label row, buttons right-aligned above the chart.
          "**:data-[streamdown='mermaid-block']:gap-0 **:data-[streamdown='mermaid-block']:p-4 **:data-[streamdown='mermaid-block']:pt-2 **:data-[streamdown='mermaid-block']:bg-transparent",
          "[&_[data-streamdown='mermaid-block']>div:first-child]:hidden",
          "[&_div:has(>[data-streamdown='mermaid-block-actions'])]:static [&_div:has(>[data-streamdown='mermaid-block-actions'])]:justify-end [&_div:has(>[data-streamdown='mermaid-block-actions'])]:-mr-2",
          "[&_[data-streamdown='mermaid-block']>div:last-child]:rounded-none [&_[data-streamdown='mermaid-block']>div:last-child]:border-0 [&_[data-streamdown='mermaid-block']>div:last-child]:bg-transparent",
          "**:data-[streamdown='code-block-body']:rounded-none! **:data-[streamdown='code-block-body']:border-0",
          "**:data-[streamdown='code-block-body']:p-3 **:data-[streamdown='code-block-body']:text-sm",
          className
        )}
        plugins={plugins}
        shikiTheme={shikiTheme}
        mermaid={mermaidOptions}
        animated={streamAnimation}
        rehypePlugins={messageRehypePlugins}
        {...props}
        remarkPlugins={allRemarkPlugins}
        components={components ? { ...markdownComponents, ...components } : markdownComponents}
      />
    );
  },
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children && prevProps.isAnimating === nextProps.isAnimating
);

MessageResponse.displayName = "MessageResponse";
