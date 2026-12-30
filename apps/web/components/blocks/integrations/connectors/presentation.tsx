import { useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, Boxes, Check, ChevronDown, ChevronRight, CircleAlert, Github, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useMobileNavBarHidden } from "@/components/blocks/mobile/mobile-nav-context";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { GatewayServiceId, GatewayServices } from "@convoy/integrations";
import type { ConnectionOverview, GatewayHealth, ManagedConnection } from "@/convex/integrations/lib/validators";
import { repositoryCount } from "../github/use-integration-status";
import { logoTint, ServiceLogo, useLogoLook } from "./service-logo";

export const group = "divide-y overflow-hidden rounded-xl border";
export const row = "flex items-center gap-3 px-4 py-3";
/** A group of one row, without a line between its parts. */
export const card = "flex items-center gap-3 rounded-xl border px-4 py-3";
export const notice = "rounded-lg border border-warning/40 bg-warning-soft p-4 text-warning-foreground";
type IconBrand = { name: string; icon: ComponentType<{ className?: string }>; tint: string; logo?: undefined; graphic?: string };
/** An icon made by hand, with the slug of its header graphic, or the slug of a service whose logo gives both the icon and the color. */
export type Brand = IconBrand | { name: string; logo: string };
export type Service = Brand & {
  resourceLabel: string;
  summary: (count: number) => string;
};

export const github: Service & IconBrand = {
  name: "GitHub",
  icon: Github,
  tint: "text-[#8197b7]",
  graphic: "github",
  resourceLabel: "Repositories",
  summary: repositoryCount,
};

function LinearIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z" />
    </svg>
  );
}

function SentryIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z" />
    </svg>
  );
}

/** A service connected through a gateway. The scopes and reads are typed after the reviewed ones, so neither can drift. */
type GatewayPresentation<Id extends GatewayServiceId> = Service & IconBrand & {
  id: Id;
  category: string;
  description: string;
  /** What one grant covers, such as a team. */
  resource: string;
  /** The other choice at sign-in: everything the account reaches, with the catalog's tools. */
  whole: string;
  scopes: GatewayServices[Id]["scopes"];
  operations: Record<keyof GatewayServices[Id]["operations"], { label: string; description: string }>;
};
export type GatewayBrand = { [Id in GatewayServiceId]: GatewayPresentation<Id> }[GatewayServiceId];

export const gatewayBrands: { [Id in GatewayServiceId]: GatewayPresentation<Id> } = {
  linear: {
    id: "linear",
    name: "Linear",
    category: "Development",
    description: "Let agents read issues from one team or the whole Linear workspace",
    icon: LinearIcon,
    tint: "text-indigo-600 dark:text-indigo-400",
    graphic: "linear",
    resource: "team",
    whole: "Whole workspace",
    resourceLabel: "Linear team",
    summary: (count: number) => `${count} ${count === 1 ? "team" : "teams"}`,
    scopes: ["read"],
    operations: {
      "linear.get_issue": { label: "Read an issue", description: "One issue by its ID, with its description, state and assignee." },
      "linear.list_issues": { label: "List open issues", description: "The team’s 50 open issues updated last, without descriptions." },
    },
  },
  sentry: {
    id: "sentry",
    name: "Sentry",
    category: "Development",
    description: "Let agents read errors from one project or the whole organization",
    icon: SentryIcon,
    tint: "text-purple-700 dark:text-purple-300",
    graphic: "sentry",
    resource: "project",
    whole: "Whole organization",
    resourceLabel: "Sentry project",
    summary: (count: number) => `${count} ${count === 1 ? "project" : "projects"}`,
    scopes: ["org:read", "event:read"],
    operations: {
      "sentry.get_issue": { label: "Read an issue", description: "One issue by its ID, with its error message, location and counts." },
      "sentry.list_issues": { label: "List unresolved issues", description: "The project’s 25 unresolved issues seen last." },
    },
  },
};

export function gatewayBrand(id: string | null): GatewayBrand | undefined {
  return Object.values(gatewayBrands).find((service) => service.id === id);
}

/** Any other service of the catalog. Its connections always cover the whole account. */
export function catalogBrand(slug: string, name: string): Service {
  return { name, logo: slug, resourceLabel: "Access", summary: () => "Whole account" };
}

export const composio: IconBrand = { name: "Composio", icon: Boxes, tint: "text-violet-600 dark:text-violet-400" };

/** One directory row, of any provider. */
export type Entry = Pick<ManagedConnection, "name" | "resources" | "agent"> & {
  connectionId: string;
  service: Service;
  identity: string;
  health: string;
  /** What the only granted resource is called. Absent with several, or when its name is unknown. */
  resourceName?: string;
  /** Why reads are stopped, and what brings them back. */
  problem?: string;
  /** Extra search terms beyond `resources`. */
  keywords?: string[];
  /** The gateway account it runs through, such as "Composio · Production". */
  via?: string;
};

export type Account = Omit<ManagedConnection, "health" | "identity" | "service"> &
  Entry & { health: "Connected" | "Expired" | "Blocked" };
export const healthLabels = {
  connected: "Connected",
  expired: "Expired",
  blocked: "Blocked",
  disconnected: "Blocked",
  off: "Blocked",
  addedInTest: "Blocked",
  addedInLive: "Blocked",
  // GitHub.
  importing: "Importing",
  failed: "Sync failed",
  unavailable: "Unavailable",
  retained: "Disconnected",
} as const satisfies Record<ConnectionOverview["health"], string>;
const addAgain = "An organization admin can add the account again in Gateway accounts, then connect the service again.";
const problems: Record<GatewayHealth, (account: string) => string | undefined> = {
  connected: () => undefined,
  expired: (account) => `Reads are stopped: ${account} needs a new API key. An organization admin can replace it in Gateway accounts.`,
  blocked: (account) =>
    `Reads are blocked: this workspace can’t use ${account} anymore. An organization admin can turn access back on in Gateway accounts.`,
  disconnected: (account) => `Reads are blocked: ${account} was disconnected for good. Add a new connection instead.`,
  off: () => "Gateway calls are off on this deployment, so reads are blocked.",
  addedInTest: (account) => `Reads are blocked: ${account} was added in test mode. ${addAgain}`,
  addedInLive: (account) => `Reads are blocked: ${account} was added in live mode, and this deployment is in test mode. ${addAgain}`,
};

/** A read-only sign-in always names its scopes, so one without any was never needed. */
export function signsIn(access: NonNullable<ManagedConnection["access"]>) {
  return !access.readOnly || access.scopes.length > 0;
}

/** Null for the reference connector's test connections, which the app doesn't show. */
export function present(item: ManagedConnection): Account | null {
  const service = gatewayBrand(item.provider) ?? (item.access && catalogBrand(item.provider, item.access.name));
  if (!service) return null;
  const open = item.access !== null && !signsIn(item.access);
  const via = `${composio.name} · ${item.route?.name ?? ""}`;
  const [name] = item.resourceNames;
  return {
    ...item,
    service,
    via,
    identity: item.identity ?? "",
    health: healthLabels[item.health],
    // The server sends the ID in place of a name it doesn't have.
    resourceName: open ? "No sign-in" : item.resources.length === 1 && name !== item.resources[0] ? name : undefined,
    problem: problems[item.health](item.route?.name ?? "the gateway account"),
    keywords: [...item.resourceNames, via],
  };
}

function useTint(brand: Brand) {
  const look = useLogoLook(brand.logo);
  return { look, tint: brand.logo === undefined ? { className: brand.tint, style: undefined } : logoTint(brand.name, look) };
}

export function Mark({ large = false, provider }: { large?: boolean; provider: Brand }) {
  const { look, tint } = useTint(provider);
  return (
    <span
      style={tint.style}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border bg-background",
        tint.className,
        large ? "size-14 rounded-2xl shadow-md ring-4 ring-background/50 sm:size-20 sm:rounded-[22px]" : "size-9 rounded-lg"
      )}
    >
      {provider.logo === undefined ? (
        <provider.icon className={large ? "size-8 sm:size-11" : "size-5"} />
      ) : (
        <ServiceLogo slug={provider.logo} name={provider.name} look={look} large={large} />
      )}
    </span>
  );
}
/** A caution the reader can act on, such as blocked access. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={cn(notice, "flex items-start gap-2.5 p-3")}>
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
export function Health({ account }: { account: Pick<Entry, "health"> }) {
  const dot = account.health === "Connected" ? "bg-success" : account.health === "Disconnected" ? "bg-muted-foreground" : "bg-warning";
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", dot)} />
      {account.health}
    </span>
  );
}
export function SearchBox({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
      <Input
        type="search"
        aria-label={label}
        placeholder={`${label}…`}
        value={value}
        onChange={(event) => change(event.target.value)}
        className="h-8 bg-background pl-8 text-sm"
      />
    </div>
  );
}
export function Switcher({
  heading = false,
  current,
  items,
  choose,
  add,
}: {
  heading?: boolean;
  current: Entry;
  items: Entry[];
  choose: (item: Entry) => void;
  /** Absent when another account can't be connected right now. */
  add?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  useMobileNavBarHidden(isMobile && open);
  if (!items.some((item) => item.service.name === current.service.name && item.connectionId !== current.connectionId))
    return (
      <span className="truncate text-foreground" aria-current="page">
        {current.name}
      </span>
    );
  const trigger = (
    <Button
      variant={heading ? "ghost" : "outline"}
      size="sm"
      className={cn("min-w-0 shrink text-foreground", heading && "px-0 text-lg font-semibold")}
      aria-label={`Switch connection: ${current.name}`}
    >
      <span className="truncate">{current.name}</span>
      <ChevronDown />
    </Button>
  );
  const picker = (
    <>
      <Command className={isMobile ? "h-auto min-h-0" : undefined}>
        <CommandInput placeholder={`Search ${current.service.name} connections…`} />
        <CommandList className="mt-2">
          <CommandEmpty>No matching connections</CommandEmpty>
          {items
            .filter((item) => item.service.name === current.service.name)
            .map((item) => (
              <CommandItem
                key={item.connectionId}
                value={`${item.connectionId} ${item.name} ${item.identity}`}
                showCheckIcon={false}
                onSelect={() => {
                  setOpen(false);
                  choose(item);
                }}
              >
                <Mark provider={item.service} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[item.identity, item.via, item.health].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {item.connectionId === current.connectionId && <Check />}
              </CommandItem>
            ))}
        </CommandList>
      </Command>
      {add && (
        <Button
          variant="ghost"
          size={isMobile ? "default" : "sm"}
          className="justify-start"
          onClick={() => {
            setOpen(false);
            add();
          }}
        >
          <Plus />
          Add another {current.service.name} account
        </Button>
      )}
    </>
  );
  if (isMobile)
    return (
      <Drawer open={open} onOpenChange={setOpen} direction="bottom">
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent aria-describedby={undefined} className="px-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <DrawerHeader>
            <DrawerTitle>Switch connection</DrawerTitle>
          </DrawerHeader>
          {picker}
        </DrawerContent>
      </Drawer>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-1">
        {picker}
      </PopoverContent>
    </Popover>
  );
}

/** Catalog connections put the account switcher in the title. */
export function DetailHeader({
  compact = false,
  back,
  account,
  accounts,
  choose,
  add,
  actions,
  footer,
}: {
  compact?: boolean;
  back: RouteTarget;
  account: Entry;
  accounts: Entry[];
  choose: (item: Entry) => void;
  add?: () => void;
  actions: ReactNode;
  footer?: ReactNode;
}) {
  const provider = account.service;
  const identity = account.identity || account.resourceName;
  const subtitle = [provider.name, compact && identity === account.name ? null : identity].filter(Boolean).join(" · ");
  const switcher = <Switcher heading={compact} items={accounts} current={account} choose={choose} add={add} />;
  return (
    <>
      <nav aria-label="Connection" className={cn("flex items-center gap-2 text-xs text-muted-foreground", compact ? "mb-3" : "mb-5")}>
        <AppLink className="flex shrink-0 items-center gap-2 hover:text-foreground" href={back}>
          <ArrowLeft className="size-3.5" />
          Connections
        </AppLink>
        {!compact && (
          <>
            <ChevronRight className="size-3 shrink-0" />
            <span className="hidden sm:inline">{provider.name}</span>
            <ChevronRight className="hidden size-3 sm:block" />
            {switcher}
          </>
        )}
      </nav>
      <Hero brand={provider} title={account.name} subtitle={subtitle} health={account.health} actions={actions} footer={footer} switcher={compact ? switcher : undefined} />
    </>
  );
}

/** Composio slugs with a drawing in `public/connection-headers`, one file per theme. */
export const headerGraphics = new Set([
  "airtable", "asana", "confluence", "discord", "figma", "github", "gitlab", "gmail",
  "googlecalendar", "googledrive", "googlesheets", "hubspot", "jira", "linear", "microsoft_teams", "notion",
  "outlook", "salesforce", "sentry", "slack", "stripe", "trello", "zendesk", "zoom",
]);

function Stripes() {
  return (
    <svg
      className="absolute top-1/2 right-0 hidden -translate-y-1/2 opacity-25 sm:block"
      width="300"
      height="180"
      viewBox="0 0 300 180"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      {Array.from({ length: 18 }, (_, index) => (
        <path key={index} d={`M${index * 15 - 80} 0l170 180`} />
      ))}
    </svg>
  );
}

/**
 * The drawing, or the stripes where the text would touch it. A clipped row holds an invisible copy of the text and a box
 * as wide as the drawing's visible part. Without room for both, the box wraps below, and the stripes above it move into view.
 */
function HeaderGraphic({ slug, title, subtitle, compact }: { slug: string; title: string; subtitle: string; compact: boolean }) {
  // A CSS background, so only the file of the app's theme loads, and none on phones.
  const file = (theme: string) => `url(/connection-headers/${slug}-${theme}.svg)`;
  return (
    <div className="@container absolute inset-0 hidden overflow-hidden sm:block">
      <div className={cn("flex h-full flex-wrap content-start", compact ? "mr-10 [--drawing:min(172px,50cqw)]" : "[--drawing:min(334px,50cqw)]")}>
        {/* Starts where the title does, in the same type as the title and the subtitle. */}
        <div
          data-title={title}
          data-subtitle={subtitle}
          className="invisible h-full max-w-full pr-3 pl-32 text-sm whitespace-nowrap before:block before:text-2xl before:font-semibold before:tracking-tight before:content-[attr(data-title)] after:block after:content-[attr(data-subtitle)]"
        />
        {/* The left of a drawing is a faint grid that text may cover. GitHub and Linear have less of it. */}
        <div className={cn("relative h-full grow", slug === "github" || slug === "linear" ? "basis-[calc(var(--drawing)*0.77)]" : "basis-[calc(var(--drawing)*0.7)]")}>
          <div
            data-testid="header-graphic"
            style={{ "--light": file("light"), "--dark": file("dark") } as CSSProperties}
            className="absolute inset-0 bg-(image:--light) bg-size-[var(--drawing)] bg-right bg-no-repeat dark:bg-(image:--dark)"
          />
          <div className="absolute inset-x-0 bottom-full h-full overflow-hidden">
            <Stripes />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The tinted card at the top of a detail page. */
export function Hero({
  switcher,
  brand,
  title,
  subtitle,
  health,
  actions,
  footer,
}: {
  switcher?: ReactNode;
  brand: Brand;
  title: string;
  subtitle: string;
  health?: string;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  const { tint } = useTint(brand);
  const graphic = brand.logo ?? brand.graphic;
  const compact = !!switcher;
  return (
    <section className={cn("overflow-hidden border", compact ? "rounded-xl" : "rounded-2xl")}>
      <div className={cn("relative isolate flex items-center gap-3", compact ? "px-4 py-3" : "p-4 sm:gap-5 sm:p-7")}>
        <div
          aria-hidden
          style={tint.style}
          className={cn("pointer-events-none absolute inset-0 -z-10 bg-linear-to-r from-current/10 via-current/3 to-current/10", tint.className)}
        >
          {graphic && headerGraphics.has(graphic) ? <HeaderGraphic compact={compact} slug={graphic} title={title} subtitle={subtitle} /> : <Stripes />}
        </div>
        <Mark large={!compact} provider={brand} />
        <div className="min-w-0 flex-1">
          <h1 className={cn("truncate text-lg font-semibold tracking-tight", compact ? "flex" : "sm:text-2xl")} title={title}>
            {switcher ?? title}
          </h1>
          <div className={compact ? "flex items-center gap-3 text-xs" : "mt-0.5"}>
            <p className={cn("text-muted-foreground", compact && "truncate")} title={subtitle}>{subtitle}</p>
            {health && <div className={cn("flex", !compact && "mt-2")}><Health account={{ health }} /></div>}
          </div>
        </div>
        {actions}
      </div>
      {footer}
    </section>
  );
}
