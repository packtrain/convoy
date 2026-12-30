import { useEffect, useState } from "react";
import { useAction } from "convex/react";
import { ChevronRight, Github } from "lucide-react";
import type { CatalogService } from "@convoy/integrations";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { GatewayAccountOption } from "@/convex/integrations/lib/validators";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Skeleton } from "@/components/ui/skeleton";
import { usePicker } from "@/hooks/ui/use-picker";
import { getMutationErrorMessage } from "@/lib/errors";
import { catalogBrand, gatewayBrand, gatewayBrands, Mark, Notice, type Service } from "./presentation";

/** What a connect panel needs to know about its service. */
export type Target = Service & { id: string };
type Catalog = { services: CatalogService[] | null; error: string | null; retry: () => void };
const loaded = new Map<string, { services: CatalogService[]; complete: boolean; at: number }>();
const dayMs = 24 * 60 * 60_000;

/**
 * Read when a picker or a panel needs it and kept for the same gateway accounts, not subscribed: it changes once a day at most.
 * Has both services and an error when one of the accounts didn't answer.
 */
export function useCatalog(projectId: Id<"projects"> | null, gateways: readonly GatewayAccountOption[], wanted: boolean): Catalog {
  const key = [projectId, ...gateways.map(({ gatewayAccountId }) => gatewayAccountId)].join();
  const list = useAction(api.integrations.catalog.list);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [, refresh] = useState(0);
  useEffect(() => {
    const own = loaded.get(key);
    if (!projectId || !wanted || (own?.complete && Date.now() - own.at < dayMs)) return;
    let current = true;
    list({ projectId })
      .then((result) => {
        loaded.set(key, { ...result, at: Date.now() });
        if (!current) return;
        setError(null);
        refresh((count) => count + 1);
      })
      .catch((cause: unknown) => {
        if (current) setError(getMutationErrorMessage(cause, "Check your connection, then try again."));
      });
    return () => {
      current = false;
    };
  }, [list, projectId, key, wanted, attempt]);
  function retry() {
    setError(null);
    setAttempt((count) => count + 1);
  }
  const own = loaded.get(key);
  const partial = own && !own.complete ? "One of this workspace’s gateway accounts didn’t answer." : null;
  return { services: own?.services ?? null, error: error ?? partial, retry };
}

/** The service a panel in the URL names. Null when the catalog doesn't have it. */
export function targetOf(id: string | null, services: CatalogService[] | null): Target | null {
  const reviewed = gatewayBrand(id);
  if (reviewed) return reviewed;
  const service = services?.find(({ slug }) => slug === id);
  return service ? { ...catalogBrand(service.slug, service.name), id: service.slug } : null;
}

/** The catalog: one entry per service, and only those this deployment can connect right now. */
export function availableServices({
  count,
  githubCount,
  github,
  gateway,
  catalog,
}: {
  count: (provider: string) => number;
  githubCount: number;
  github: () => void;
  gateway?: (id: string) => void;
  catalog: CatalogService[] | null;
}) {
  return [
    {
      id: "github",
      name: "GitHub",
      category: "Development",
      keywords: "",
      description: "Repositories, pull requests and issues",
      open: github,
      icon: (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background">
          <Github className="size-5" />
        </span>
      ),
      count: githubCount,
    },
    ...Object.values(gatewayBrands).map((service) => ({
      id: service.id as string,
      name: service.name,
      category: service.category,
      keywords: "",
      description: service.description,
      open: gateway && (() => gateway(service.id)),
      icon: <Mark provider={service} />,
      count: count(service.id),
    })),
    ...(catalog ?? [])
      .filter(({ slug }) => !gatewayBrand(slug))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ slug, name, category, description, keywords }) => ({
        id: slug,
        name,
        category,
        description,
        keywords,
        open: gateway && (() => gateway(slug)),
        icon: <Mark provider={catalogBrand(slug, name)} />,
        count: count(slug),
      })),
  ].filter((item) => item.open);
}

export type Services = ReturnType<typeof availableServices>;

/** Every word has to be somewhere. A name comes before a category or a description. */
function rank(value: string, search: string, keywords: string[] = []) {
  const [name, rest] = [value.toLowerCase(), keywords.join(" ").toLowerCase()];
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.every((word) => name.includes(word) || rest.includes(word))) return 0;
  return name.startsWith(words[0] ?? "") ? 1 : words.every((word) => name.includes(word)) ? 0.8 : 0.4;
}

function categories(services: Services) {
  const names = [...new Set(services.map((item) => item.category))].sort((a, b) => a.localeCompare(b));
  return ["All services", ...names.filter((name) => name !== "Other"), ...names.filter((name) => name === "Other")];
}

type PickerProps = {
  project: string;
  services: Services;
  /** Null when no service comes from a gateway. */
  catalog: Catalog | null;
  close: () => void;
};
export function ServicePicker({ project, services, catalog, close }: PickerProps) {
  const [category, select] = useState("All services");
  const { mobile, Root, Content, Title, Description } = usePicker();
  return (
    <Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Content className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 shadow-xl max-md:pb-[max(1rem,env(safe-area-inset-bottom))] md:max-w-[45rem]">
        <div className="px-5 pt-4 pb-3 max-md:text-center md:pr-12">
          <Title>Add connection</Title>
          <Description className="mt-1 truncate text-xs">{project}</Description>
        </div>
        <Command label="Services" loop filter={rank} className="h-auto min-h-0 bg-background p-0">
          <div className="shrink-0 border-b px-4 pb-3 [&_[data-slot=command-input-wrapper]]:p-0">
            <CommandInput autoFocus={!mobile} placeholder="Search services…" />
          </div>
          <div className="flex min-h-0 flex-col md:h-[min(26rem,55dvh)] md:flex-row">
            <div
              role="group"
              aria-label="Service category"
              onKeyDown={(event) => event.stopPropagation()}
              className="flex shrink-0 gap-1 overflow-auto border-b bg-muted/20 p-2 md:w-44 md:flex-col md:border-r md:border-b-0"
            >
              {categories(services).map((label) => (
                <Button
                  key={label}
                  size="sm"
                  variant="ghost"
                  aria-pressed={label === category}
                  className="shrink-0 justify-start text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground sm:h-8 sm:text-sm"
                  onClick={() => select(label)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <CommandList className="min-h-0 max-h-none min-w-0 grow p-1.5">
              {(!catalog || catalog.services) && <CommandEmpty>No matches. Try another search or category.</CommandEmpty>}
              {services
                .filter((item) => category === "All services" || item.category === category)
                .map((item) => (
                  <CommandItem
                    key={item.id}
                    value={`${item.name} ${item.id}`}
                    keywords={[item.category, item.keywords, item.description]}
                    showCheckIcon={false}
                    className="gap-3 px-3 py-2"
                    onSelect={item.open}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{item.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
                    </span>
                    {item.count > 0 && (
                      <span className="text-xs text-muted-foreground max-sm:hidden">
                        {item.count} {item.count === 1 ? "account" : "accounts"}
                      </span>
                    )}
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </CommandItem>
                ))}
              {catalog?.error && (
                <div className="p-3">
                  <Notice>
                    <p>Couldn’t load the other services. {catalog.error}</p>
                    <Button size="sm" variant="outline" className="mt-2" onClick={catalog.retry}>
                      Try again
                    </Button>
                  </Notice>
                </div>
              )}
              {catalog && !catalog.services && !catalog.error && (
                <div role="status" aria-label="Loading services">
                  {[1, 2, 3, 4].map((index) => (
                    <div key={index} className="flex items-center gap-3 px-3 py-2">
                      <Skeleton className="size-9 rounded-lg" />
                      <div className="flex-1 space-y-1.5">
                        <Skeleton className="h-4 w-28" />
                        <Skeleton className="h-3 w-3/4" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CommandList>
          </div>
          <div className="flex shrink-0 items-center gap-4 border-t bg-muted/30 px-5 py-2.5 text-xs text-muted-foreground max-md:hidden">
            <span>↑ ↓ Navigate</span>
            <span>↵ Select</span>
            <span className="ml-auto">Esc Close</span>
          </div>
        </Command>
      </Content>
    </Root>
  );
}
