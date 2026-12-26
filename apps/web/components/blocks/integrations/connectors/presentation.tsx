import { useState, type ComponentType, type ReactNode } from "react";
import { ArrowLeft, Boxes, Check, ChevronDown, ChevronRight, CircleAlert, Globe, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useMobileNavBarHidden } from "@/components/blocks/mobile/mobile-nav-context";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { GatewayHealth, ManagedConnection } from "@/convex/integrations/lib/validators";

export const group = "divide-y overflow-hidden rounded-xl border";
export const row = "flex items-center gap-3 px-4 py-3";
export const notice = "rounded-lg border border-warning/40 bg-warning-soft p-4 text-warning-foreground";
export type Brand = { name: string; icon: ComponentType<{ className?: string }>; tint: string };
export type Service = Brand & {
  resourceLabel: string;
  summary: (count: number) => string;
  native?: string;
  agent?: string;
};

export const reference: Service = {
  name: "Reference",
  icon: Globe,
  tint: "text-info",
  resourceLabel: "Sites",
  summary: (count: number) => `${count} ${count === 1 ? "site" : "sites"}`,
  native: "Show test counts for the selected sites on this page.",
  agent: "Allow project agents to read selected site counts through Convoy CLI and MCP.",
};

function LinearIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M3 5.7A11 11 0 0 1 18.3 21Z M2 7l15 15-2.5.8L1.2 9.5Z M1 11.5 12.5 23A11 11 0 0 1 1 11.5" />
    </svg>
  );
}

export const linear: Service = {
  name: "Linear",
  icon: LinearIcon,
  tint: "text-indigo-600 dark:text-indigo-400",
  resourceLabel: "Linear team",
  summary: (count: number) => `${count} ${count === 1 ? "team" : "teams"}`,
  agent: "Allow project agents to read issues in this team through Convoy CLI and MCP. No write access.",
};

export const composio: Brand = { name: "Composio", icon: Boxes, tint: "text-violet-600 dark:text-violet-400" };

/** One directory row, of any provider. */
export type Entry = Pick<ManagedConnection, "name" | "resources" | "native" | "agent"> & {
  connectionId: string;
  service: Service;
  identity: string;
  health: string;
  /** Why reads are stopped, and what brings them back. */
  problem?: string;
  /** Extra search terms beyond `resources`. */
  keywords?: string[];
};

export type Account = Omit<ManagedConnection, "health" | "identity"> & Entry & { health: "Connected" | "Unavailable" | "Expired" | "Blocked" };
export const healthLabels = {
  connected: "Connected",
  expired: "Expired",
  blocked: "Blocked",
  disconnected: "Blocked",
  off: "Blocked",
} as const;
const problems: Record<GatewayHealth, (account: string) => string | undefined> = {
  connected: () => undefined,
  expired: (account) => `Reads are stopped: ${account} needs a new API key. An organization admin can replace it in Gateway accounts.`,
  blocked: (account) =>
    `Reads are blocked: this project can’t use ${account} anymore. An organization admin can turn access back on in Gateway accounts.`,
  disconnected: (account) => `Reads are blocked: ${account} was disconnected for good. Add a new connection instead.`,
  off: () => "Gateway calls are off on this deployment, so reads are blocked.",
};

export function present(item: ManagedConnection, configured: boolean): Account[] {
  if (item.provider === "linear")
    return [
      {
        ...item,
        service: linear,
        identity: item.identity ?? "",
        health: healthLabels[item.health],
        problem: problems[item.health](item.route?.name ?? "the gateway account"),
        keywords: item.resourceNames,
      },
    ];
  if (!["reference", "reference-native", "reference-tools"].includes(item.provider)) return [];
  return [
    {
      ...item,
      service: reference,
      identity: item.kind === "oauth" ? "Simulated OAuth" : "Test API key",
      health: configured ? "Connected" : "Unavailable",
    },
  ];
}

export function Mark({ large = false, provider }: { large?: boolean; provider: Pick<Brand, "icon" | "tint"> }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center border bg-background",
        provider.tint,
        large ? "size-14 rounded-2xl shadow-md ring-4 ring-background/50 sm:size-20 sm:rounded-[22px]" : "size-9 rounded-lg"
      )}
    >
      <provider.icon className={large ? "size-8 sm:size-11" : "size-5"} />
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
  current,
  items,
  choose,
  add,
}: {
  current: Entry;
  items: Entry[];
  choose: (item: Entry) => void;
  /** Absent when another account can't be connected right now. */
  add?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  useMobileNavBarHidden(isMobile && open);
  if (!items.some((item) => item.service === current.service && item.connectionId !== current.connectionId))
    return (
      <span className="truncate text-foreground" aria-current="page">
        {current.name}
      </span>
    );
  const trigger = (
    <Button variant="outline" size="sm" className="min-w-0 shrink text-foreground" aria-label={`Switch connection: ${current.name}`}>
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
            .filter((item) => item.service === current.service)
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
                    {item.identity} · {item.health}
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

/** The breadcrumb with its account switcher, then the tinted hero with the service mark and `actions`. */
export function DetailHeader({
  back,
  account,
  accounts,
  choose,
  add,
  actions,
}: {
  back: RouteTarget;
  account: Entry;
  accounts: Entry[];
  choose: (item: Entry) => void;
  add?: () => void;
  actions: ReactNode;
}) {
  const provider = account.service;
  return (
    <>
      <nav aria-label="Connection" className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <AppLink className="flex shrink-0 items-center gap-2 hover:text-foreground" href={back}>
          <ArrowLeft className="size-3.5" />
          Connections
        </AppLink>
        <ChevronRight className="size-3 shrink-0" />
        <span className="hidden sm:inline">{provider.name}</span>
        <ChevronRight className="hidden size-3 sm:block" />
        <Switcher items={accounts} current={account} choose={choose} add={add} />
      </nav>
      <Hero brand={provider} title={account.name} subtitle={`${provider.name} · ${account.identity}`} health={account.health} actions={actions} />
    </>
  );
}

/** The tinted card at the top of a detail page. */
export function Hero({
  brand,
  title,
  subtitle,
  health,
  actions,
}: {
  brand: Brand;
  title: string;
  subtitle: string;
  health?: string;
  actions?: ReactNode;
}) {
  return (
      <section className="relative isolate flex items-center gap-3 overflow-hidden rounded-2xl border p-4 sm:gap-5 sm:p-7">
        <div
          aria-hidden
          className={`pointer-events-none absolute inset-0 -z-10 bg-linear-to-r from-current/10 via-current/3 to-current/10 ${brand.tint}`}
        >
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
        </div>
        <Mark large provider={brand} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-2xl" title={title}>
            {title}
          </h1>
          <p className="mt-0.5 text-muted-foreground">{subtitle}</p>
          {health && (
            <div className="mt-2 flex">
              <Health account={{ health }} />
            </div>
          )}
        </div>
        {actions}
      </section>
  );
}
