import * as React from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const emptyMessageSizeClasses = {
  default: "p-4 text-sm",
  compact: "p-2 text-sm",
  loose: "px-3 py-8 text-sm",
  inline: "px-2 pb-2 text-xs",
} as const;

interface EmptyMessageProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: keyof typeof emptyMessageSizeClasses;
}

const EmptyMessage = React.forwardRef<HTMLDivElement, EmptyMessageProps>(
  ({ className, size = "default", ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "text-center text-muted-foreground",
        emptyMessageSizeClasses[size],
        className
      )}
      {...props}
    />
  )
);
EmptyMessage.displayName = "EmptyMessage";

const emptyVariantClasses = {
  default: "",
  dashed: "rounded-lg border border-dashed border-border text-sm text-muted-foreground",
  /** A framed panel for an empty state with shortcuts below its actions. */
  panel: "rounded-2xl border bg-gradient-to-b from-muted/30 to-transparent px-4 pt-7 pb-5 sm:pt-10 sm:pb-8",
} as const;

interface EmptyProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `dashed` frames a bare text message, such as no search matches. */
  variant?: keyof typeof emptyVariantClasses;
}

const Empty = React.forwardRef<HTMLDivElement, EmptyProps>(
  ({ className, variant = "default", ...props }, ref) => (
    <div
      ref={ref}
      data-slot="empty"
      className={cn(
        "flex flex-col items-center justify-center text-center p-8",
        emptyVariantClasses[variant],
        className
      )}
      {...props}
    />
  )
);
Empty.displayName = "Empty";

const EmptyHeader = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex flex-col items-center gap-2", className)}
    {...props}
  />
));
EmptyHeader.displayName = "EmptyHeader";

interface EmptyMediaProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `tile` puts the icon in a raised tile over a dotted backdrop. */
  variant?: "icon" | "image" | "tile";
}

const EmptyMedia = React.forwardRef<HTMLDivElement, EmptyMediaProps>(
  ({ className, variant = "icon", children, ...props }, ref) =>
    variant === "tile" ? (
      <div ref={ref} aria-hidden className={cn("relative flex h-14 w-36 items-center justify-center", className)} {...props}>
        <div className="absolute inset-0 bg-[radial-gradient(currentColor_1px,transparent_1px)] bg-size-[8px_8px] text-muted-foreground/30 mask-radial-from-30%" />
        <div className="relative grid size-12 place-items-center rounded-2xl border bg-background text-muted-foreground shadow-sm ring-4 ring-muted/60 [&>svg]:size-6 [&>svg]:stroke-[1.6]">
          {children}
        </div>
      </div>
    ) : (
    <div
      ref={ref}
      className={cn(
        "flex items-center justify-center",
        variant === "icon" &&
          "size-12 rounded-full bg-muted text-muted-foreground [&>svg]:size-6",
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
);
EmptyMedia.displayName = "EmptyMedia";

interface EmptyTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
  /** Page-level states (not found) render the page's `h1`. */
  as?: "h1" | "h2" | "h3";
}

const EmptyTitle = React.forwardRef<HTMLHeadingElement, EmptyTitleProps>(
  ({ as: Heading = "h3", className, ...props }, ref) => (
    <Heading
      ref={ref}
      className={cn("text-base font-semibold text-foreground", className)}
      {...props}
    />
  )
);
EmptyTitle.displayName = "EmptyTitle";

const EmptyDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p
    ref={ref}
    className={cn("text-sm text-muted-foreground max-w-sm text-pretty", className)}
    {...props}
  />
));
EmptyDescription.displayName = "EmptyDescription";

const EmptyContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("mt-4", className)} {...props} />
));
EmptyContent.displayName = "EmptyContent";

/** A labelled divider and a row of shortcuts below an empty state's actions. */
function EmptySection({ label, className, children, ...props }: React.HTMLAttributes<HTMLDivElement> & { label: React.ReactNode }) {
  return (
    <div className={cn("mt-6 w-full max-w-md", className)} {...props}>
      <h3 className="mb-6 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        {label}
      </h3>
      <div className="flex flex-wrap justify-center gap-2 sm:gap-3">{children}</div>
    </div>
  );
}

/** A card button for one shortcut inside `EmptySection`. */
function EmptyShortcut({ icon, className, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: React.ReactNode }) {
  return (
    <button
      type="button"
      className={cn(
        "group flex min-w-32 flex-1 items-center gap-2 rounded-xl border bg-background p-2.5 text-left shadow-xs transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring sm:max-w-56 sm:gap-3 sm:p-3",
        className
      )}
      {...props}
    >
      {icon}
      <span className="flex-1 font-medium">{children}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground max-sm:hidden" />
    </button>
  );
}

const emptyStateVariants = {
  default: { root: "default", media: "icon", header: "", title: "", description: "", action: "" },
  panel: {
    root: "panel",
    media: "tile",
    header: "gap-0",
    title: "mt-4 text-lg tracking-tight",
    description: "mt-1.5 leading-relaxed",
    action: "mt-5 flex flex-wrap items-center justify-center gap-2 max-sm:w-full max-sm:flex-col-reverse max-sm:[&>*]:h-10 max-sm:[&>*]:w-full",
  },
} as const satisfies Record<string, { root: keyof typeof emptyVariantClasses; media: EmptyMediaProps["variant"] } & Record<"header" | "title" | "description" | "action", string>>;

interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  icon: LucideIcon;
  title: React.ReactNode;
  /** Page-level states (not found) render the page's `h1`. */
  titleAs?: EmptyTitleProps["as"];
  description?: React.ReactNode;
  /** A create button, or richer content such as a command or a template list. */
  action?: React.ReactNode;
  actionClassName?: string;
  /** Center vertically in a flex column. Panels keep their natural height. */
  fill?: boolean;
  /** `panel` frames it as a labelled region; put `EmptySection`s in `children`. */
  variant?: keyof typeof emptyStateVariants;
}

/** The page- and section-level empty state (docs/guidelines/frontend-development.md#empty-states). */
const EmptyState = React.forwardRef<HTMLDivElement, EmptyStateProps>(
  ({ icon: Icon, title, titleAs, description, action, actionClassName, fill = false, variant = "default", className, children, ...props }, ref) => {
    const styles = emptyStateVariants[variant];
    const heading = React.useId();
    return (
      <Empty
        ref={ref}
        variant={styles.root}
        className={cn(fill && (variant === "panel" ? "my-auto shrink-0" : "flex-1"), className)}
        {...(variant === "panel" && { role: "region", "aria-labelledby": heading })}
        {...props}
      >
        <EmptyHeader className={styles.header}>
          <EmptyMedia variant={styles.media}>
            <Icon />
          </EmptyMedia>
          <EmptyTitle id={heading} as={titleAs} className={styles.title}>
            {title}
          </EmptyTitle>
          {description ? <EmptyDescription className={styles.description}>{description}</EmptyDescription> : null}
        </EmptyHeader>
        {action ? <EmptyContent className={cn(styles.action, actionClassName)}>{action}</EmptyContent> : null}
        {children}
      </Empty>
    );
  }
);
EmptyState.displayName = "EmptyState";

interface EmptyListProps {
  empty: boolean;
  title: string;
  description: string;
  /** The add button, which stays mounted when the first item lands, so it keeps its focus. */
  children?: React.ReactNode;
}

/** What goes under a list inside a form: its add button, and a title and one line over it while the list is empty. */
function EmptyList({ empty, title, description, children }: EmptyListProps) {
  return (
    <>
      {empty ? (
        <div className="pt-3 text-center text-sm">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{description}</p>
        </div>
      ) : null}
      {children ? <div className={empty ? "flex justify-center pb-3 pt-1" : undefined}>{children}</div> : null}
    </>
  );
}

export {
  EmptyState,
  EmptyList,
  EmptyMessage,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptySection,
  EmptyShortcut,
};
