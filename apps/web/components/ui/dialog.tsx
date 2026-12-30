"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { ActionButton } from "@/components/custom/action-button";
import type { VariantProps } from "class-variance-authority";
import { XIcon } from "lucide-react";

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs fixed inset-0 isolate z-50",
        className
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeButtonClassName = "",
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  closeButtonClassName?: string;
}) {
  const { rememberOpener, focusOpener } = useOpenerFocus(onCloseAutoFocus);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "bg-background data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 ring-foreground/10 grid max-w-[calc(100%-2rem)] gap-4 rounded-xl p-4 text-sm ring-1 grid-cols-1 duration-100 sm:max-w-sm fixed top-1/2 left-1/2 z-50 w-full -translate-x-1/2 -translate-y-1/2 outline-none",
          className
        )}
        {...props}
        onCloseAutoFocus={focusOpener}
      >
        {rememberOpener}
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button variant="ghost" className={cn("absolute top-2 right-2", closeButtonClassName)} size="icon-sm">
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

/**
 * Returns focus to what opened a dialog. Without a trigger Radix has nothing to refocus, so focus would drop to the
 * body. `rememberOpener` goes inside the content, which mounts as the dialog opens.
 */
function useOpenerFocus(onCloseAutoFocus: ((event: Event) => void) | undefined) {
  const opener = React.useRef<HTMLElement | null>(null);
  return {
    rememberOpener: <RememberOpener openerRef={opener} />,
    focusOpener: (event: Event) => {
      onCloseAutoFocus?.(event);
      const target = opener.current;
      if (event.defaultPrevented || !target?.isConnected || target === document.body) return;
      event.preventDefault();
      target.focus();
    },
  };
}

/** The focused element; for a menu item, which is gone once its menu closes, the menu's trigger (OS-3340). */
function currentOpener() {
  if (typeof document === "undefined") return null;
  let element: Element | null = document.activeElement;
  for (let menu = element?.closest('[role="menu"]'); menu; menu = element?.closest('[role="menu"]')) {
    element = document.getElementById(menu.getAttribute("aria-labelledby") ?? "");
  }
  return element instanceof HTMLElement ? element : null;
}

/** Notes the opener during render, before an `autoFocus` child takes focus. */
function RememberOpener({ openerRef }: { openerRef: React.RefObject<HTMLElement | null> }) {
  const [element] = React.useState(currentOpener);
  React.useLayoutEffect(() => {
    openerRef.current = element;
  }, [element, openerRef]);
  return null;
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("gap-2 flex flex-col", className)} {...props} />;
}

/** The title row of a `p-0` dialog: its 20px content box is centred on the close button (8px + 28px / 2). */
function DialogTitleBar({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-title-bar" className={cn("flex h-8 items-center pt-3 pr-11 pl-4", className)} {...props} />;
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("bg-muted/50 -mx-4 -mb-4 rounded-b-xl border-t p-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("text-sm leading-none font-medium", className)} {...props} />;
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground *:[a]:hover:text-foreground text-sm *:[a]:underline *:[a]:underline-offset-3", className)}
      {...props}
    />
  );
}

const TITLED_DIALOG_SIZE_CLASSES = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-md",
  lg: "sm:max-w-lg",
  xl: "sm:max-w-xl",
  "2xl": "sm:max-w-2xl",
  "3xl": "sm:max-w-3xl",
  "4xl": "sm:max-w-4xl",
  "5xl": "sm:max-w-5xl",
  "6xl": "sm:max-w-6xl",
  "7xl": "sm:max-w-7xl",
  "8xl": "sm:max-w-8xl",
  "9xl": "sm:max-w-9xl",
} as const;

interface TitledDialogProps extends Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "onOpenChange"> {
  title?: string;
  description?: React.ReactNode;
  screenReaderTitle?: string;
  onOpen?(): void;
  onClose?(): void;
  dialogContentClassName?: string;
  /** `sr-only` keeps the dialog described for assistive tech without visible copy. */
  descriptionClassName?: string;
  dismissible?: boolean;
  showCloseButton?: boolean;
  size?: keyof typeof TITLED_DIALOG_SIZE_CLASSES;
  onOpenAutoFocus?: React.ComponentProps<typeof DialogContent>["onOpenAutoFocus"];
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
}

/** A dialog with a title and description header, driven by `open` and `onClose`. */
function TitledDialog({
  open,
  children,
  onOpen,
  onClose,
  title,
  description,
  screenReaderTitle,
  dialogContentClassName,
  descriptionClassName,
  size = "xl",
  dismissible = true,
  showCloseButton = dismissible,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: TitledDialogProps) {
  function handleOpenChange(isOpen: boolean) {
    if (isOpen) {
      onOpen?.();
    } else {
      onClose?.();
    }
  }

  // Radix can leave `pointer-events: none` and `aria-hidden` on the body after
  // close (shadcn-ui/ui#5953); clear them once the exit animation ends.
  React.useEffect(() => {
    if (!open) {
      const timeoutId = setTimeout(() => {
        document.body.style.pointerEvents = "";
        document.body.removeAttribute("aria-hidden");
      }, 200);
      return () => clearTimeout(timeoutId);
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} {...props}>
      <DialogContent
        className={cn(TITLED_DIALOG_SIZE_CLASSES[size], dialogContentClassName)}
        // Radix's opt-out for a dialog with no description.
        {...(description ? {} : { "aria-describedby": undefined })}
        showCloseButton={showCloseButton}
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
        onInteractOutside={dismissible ? undefined : (e) => e.preventDefault()}
      >
        {!title && screenReaderTitle ? <DialogTitle className="sr-only">{screenReaderTitle}</DialogTitle> : null}
        {(title || description) && (
          <DialogHeader>
            {title && <DialogTitle>{title}</DialogTitle>}
            {description && <DialogDescription className={descriptionClassName}>{description}</DialogDescription>}
          </DialogHeader>
        )}
        {children}
      </DialogContent>
    </Dialog>
  );
}

interface DialogActionButtonProps extends VariantProps<typeof buttonVariants> {
  label?: string;
  onClick?: () => void;
  autoCloseOnClick?: boolean;
  visible?: boolean;
  disabled?: boolean;
}

interface ConfirmDialogProps extends TitledDialogProps {
  disabled?: boolean;
  cancel?: DialogActionButtonProps;
  confirm?: DialogActionButtonProps;
  text?: string;
  busy?: boolean;
}

/** A titled dialog with Cancel and a busy-aware confirm button in the footer. */
function ConfirmDialog({ onClose, cancel, confirm, disabled, children, text, busy, ...props }: ConfirmDialogProps) {
  const isCancelVisible = cancel?.visible !== false;
  const isConfirmVisible = confirm?.visible !== false;
  return (
    <TitledDialog onClose={onClose} {...props}>
      {text && <p className="text-muted-foreground pt-2 text-sm">{text}</p>}
      {children}
      <DialogFooter>
        {isCancelVisible && (
          <Button
            disabled={disabled}
            onClick={() => {
              cancel?.onClick?.();
              if (cancel?.autoCloseOnClick !== false) {
                onClose?.();
              }
            }}
            variant={cancel?.variant ?? "secondary"}
          >
            {cancel?.label ?? "Cancel"}
          </Button>
        )}
        {isConfirmVisible && (
          <ActionButton
            busy={busy}
            disabled={busy || confirm?.disabled}
            onClick={() => {
              confirm?.onClick?.();
              if (confirm?.autoCloseOnClick !== false) {
                onClose?.();
              }
            }}
            variant={confirm?.variant ?? "default"}
          >
            {confirm?.label ?? "Save"}
          </ActionButton>
        )}
      </DialogFooter>
    </TitledDialog>
  );
}

export type { ConfirmDialogProps, DialogActionButtonProps, TitledDialogProps };

export {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTitleBar,
  DialogTrigger,
  TitledDialog,
  useOpenerFocus,
};
