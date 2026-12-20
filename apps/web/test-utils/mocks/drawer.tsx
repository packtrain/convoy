import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

const DrawerMockContext = createContext<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
} | null>(null);

export function Drawer({
  open,
  onOpenChange,
  direction,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  direction?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}) {
  return (
    <DrawerMockContext.Provider value={{ open, onOpenChange }}>
      <div data-testid="drawer-root" data-direction={direction}>
        {children}
        {open ? (
          <button type="button" onClick={() => onOpenChange(false)}>
            Dismiss drawer
          </button>
        ) : null}
      </div>
    </DrawerMockContext.Provider>
  );
}

export function DrawerTrigger({
  children,
}: {
  asChild?: boolean;
  children: ReactElement<{ onClick?: (event: MouseEvent) => void }>;
}) {
  const drawer = useContext(DrawerMockContext);

  return cloneElement(children, {
    onClick: (event: MouseEvent) => {
      children.props.onClick?.(event);
      drawer?.onOpenChange(true);
    },
  });
}

export function DrawerContent({
  children,
  onEscapeKeyDown,
  ...props
}: HTMLAttributes<HTMLDivElement> & { onEscapeKeyDown?: (event: KeyboardEvent) => void }) {
  const drawer = useContext(DrawerMockContext);
  const open = drawer?.open ?? false;
  const onOpenChange = drawer?.onOpenChange;
  // As Radix's dismissable layer: Escape on document capture, before bubble listeners; preventDefault keeps it open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onEscapeKeyDown?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      onOpenChange?.(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, onOpenChange, onEscapeKeyDown]);

  return open ? <div {...props}>{children}</div> : null;
}

export function DrawerDescription(
  props: HTMLAttributes<HTMLParagraphElement>
) {
  return <p {...props} />;
}

export function DrawerHeader(props: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} />;
}

export function DrawerTitle(props: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 {...props} />;
}
