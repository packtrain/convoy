import { useState } from "react";
import { ChevronRight, Github } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { usePicker } from "@/hooks/ui/use-picker";
import { gatewayBrands, Mark, reference as referenceService, type GatewayBrand, type Service } from "./presentation";

/** The catalog: one entry per service, and only those this deployment can connect right now. */
export function availableServices({
  count,
  githubCount,
  reference,
  github,
  gateway,
}: {
  count: (service: Service) => number;
  githubCount: number;
  reference?: () => void;
  github: () => void;
  gateway?: (service: GatewayBrand) => void;
}) {
  return [
    {
      name: "GitHub",
      category: "Development",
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
      name: service.name,
      category: service.category,
      description: service.description,
      open: gateway && (() => gateway(service)),
      icon: <Mark provider={service} />,
      count: count(service),
    })),
    {
      name: referenceService.name,
      category: "Testing",
      description: "Read test counts from selected sites",
      open: reference,
      icon: <Mark provider={referenceService} />,
      count: count(referenceService),
    },
  ].filter((item) => item.open);
}

export type Services = ReturnType<typeof availableServices>;

export function ServicePicker({ project, services, close }: { project: string; services: Services; close: () => void }) {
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
        <Command label="Services" loop className="h-auto min-h-0 bg-background p-0">
          <div className="shrink-0 border-b px-4 pb-3 [&_[data-slot=command-input-wrapper]]:p-0">
            <CommandInput autoFocus={!mobile} placeholder="Search services…" />
          </div>
          <div className="flex min-h-0 flex-col md:flex-row">
            <div
              role="group"
              aria-label="Service category"
              onKeyDown={(event) => event.stopPropagation()}
              className="flex shrink-0 gap-1 overflow-auto border-b bg-muted/20 p-2 md:w-44 md:flex-col md:border-r md:border-b-0"
            >
              {["All services", ...new Set(services.map((item) => item.category))].map((label) => (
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
            <CommandList className="min-h-0 max-h-none min-w-0 grow p-1.5 md:h-[min(20.25rem,50dvh)]">
              <CommandEmpty>No matches. Try another search or category.</CommandEmpty>
              {services
                .filter((item) => category === "All services" || item.category === category)
                .map((item) => (
                  <CommandItem
                    key={item.name}
                    value={item.name}
                    keywords={[item.description, item.category]}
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
