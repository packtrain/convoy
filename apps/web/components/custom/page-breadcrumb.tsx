import { Fragment, type ComponentProps, type ReactNode } from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

export interface PageBreadcrumbParent {
  /** Anything but text brings its own markup, e.g. a menu of the parents left out. */
  label: ReactNode;
  /** Without one the parent is plain text. */
  href?: RouteTarget | string;
  title?: string;
  /** For a label that says nothing read aloud, like "…". */
  ariaLabel?: string;
  /** Also applies to the separator after it, so hiding a parent hides both. */
  className?: string;
  /** For the item around the link, e.g. to make it a drop target. */
  itemProps?: ComponentProps<"li">;
  /** Beside the link in that item, e.g. what a drop there does. */
  note?: ReactNode;
}

/** A page's way back: its parents, then the page itself. A `page` that isn't text brings its own markup. */
export function PageBreadcrumb({
  parents,
  page,
  pageClassName,
  className,
}: {
  parents: PageBreadcrumbParent[];
  page: ReactNode;
  pageClassName?: string;
  className?: string;
}) {
  return (
    <Breadcrumb className={cn("min-w-0", className)}>
      <BreadcrumbList className="flex-nowrap">
        {parents.map((parent, index) => (
          // Two parents can share a label: nested folders of one name.
          <Fragment key={index}>
            <BreadcrumbItem {...parent.itemProps} className={cn("min-w-0 shrink-0", parent.className, parent.itemProps?.className)}>
              {parent.href ? (
                <BreadcrumbLink asChild className="truncate">
                  <AppLink href={parent.href} title={parent.title} aria-label={parent.ariaLabel}>
                    {parent.label}
                  </AppLink>
                </BreadcrumbLink>
              ) : typeof parent.label !== "string" ? (
                parent.label
              ) : (
                <span title={parent.title} className="truncate">{parent.label}</span>
              )}
              {parent.note}
            </BreadcrumbItem>
            <BreadcrumbSeparator className={cn(parent.className, "shrink-0")} />
          </Fragment>
        ))}
        <BreadcrumbItem className={cn("min-w-0", pageClassName)}>
          {typeof page === "string" ? <BreadcrumbPage className="truncate">{page}</BreadcrumbPage> : page}
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}
