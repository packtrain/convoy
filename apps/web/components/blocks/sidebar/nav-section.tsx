import { Button } from "@/components/ui/button";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ElementType } from "react";
import { cva, type VariantProps } from "class-variance-authority";

export function NavSection({
  Icon,
  title,
  children,
  className,
  actions,
}: {
  Icon?: ElementType;
  title: string;
  children: React.ReactNode;
  className?: string;
  actions?: React.ReactNode;
  actionsLeft?: React.ReactNode;
}) {
  return (
    <SidebarGroup className={className}>
      <div className="flex justify-between items-center w-full">
        <SidebarGroupLabel>
          {Icon && <Icon className="size-4 shrink-0 mr-2" />}
          {title}
        </SidebarGroupLabel>
        {actions}
      </div>
      <SidebarGroupContent>{children}</SidebarGroupContent>
    </SidebarGroup>
  );
}

const navSectionButtonVariants = cva("", {
  variants: {
    variant: {
      default: "",
      hover: "group-hover/section:opacity-100 opacity-0",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

export function NavSectionButton({
  children,
  className,
  onClick,
  Icon,
  variant,
  ...props
}: {
  children?: React.ReactNode;
  className?: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  Icon?: ElementType;
  variant?: VariantProps<typeof navSectionButtonVariants>["variant"];
} & Omit<React.ComponentPropsWithoutRef<typeof Button>, "variant">) {
  return (
    <Button
      variant="ghost"
      size="xs"
      className={cn("px-2 has-[>svg]:px-1 text-muted-foreground mr-0.5", navSectionButtonVariants({ variant }), className)}
      onClick={(e) => {
        onClick?.(e);
        e.stopPropagation();
      }}
      {...props}
    >
      {Icon && <Icon className="size-4 shrink-0" />}
      {children}
    </Button>
  );
}

export function NavItemsSkeleton({ count = 3, className }: { count?: number; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-2 px-2", className)}>
      {Array.from({ length: count }).map((_, index) => (
        <Skeleton key={index} className="h-4 rounded-sm" />
      ))}
    </div>
  );
}

export function NavItemsEmptyState({ title, className, ...props }: { title: string; className?: string } & React.ComponentPropsWithoutRef<typeof SidebarMenuButton>) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton type="button" className={cn("cursor-pointer text-muted-foreground", className)} {...props}>
        {title}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
