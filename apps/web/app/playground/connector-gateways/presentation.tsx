import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import type { ReactNode } from "react";
import { Info, ArrowLeft, Boxes, CircleAlert, X, Layers, Triangle, Plug } from "lucide-react";
import { Button } from "@/components/ui/button";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { cn } from "@/lib/utils";
import { services as brands, type Provider } from "../connectors/fixtures";
import { type Gateway, type Connection, scopes, health, cost, type Method } from "./fixtures";
import { Switch } from "@/components/ui/switch";

export const muted = "text-xs text-muted-foreground";
export const row = "flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left";
export const actionable = row + " cursor-pointer transition-colors hover:bg-muted/60 focus-visible:bg-muted";
export const group = "divide-y overflow-hidden rounded-xl border bg-background";
export function Help({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={"About " + label}
          className="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none after:absolute after:-inset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-foreground"
        >
          <Info className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        side="top"
        collisionPadding={12}
        sideOffset={8}
        className="w-64 max-w-[calc(100vw-24px)] p-3 text-[13px] leading-5"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
export function FormField({ id, label, help, children }: { id: string; label: string; help?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <Label htmlFor={id} className="text-[13px] font-medium leading-4">
          {label}
        </Label>
        {help && <Help label={label}>{help}</Help>}
      </div>
      {children}
    </div>
  );
}

export function FieldSelect({
  id,
  value,
  onChange,
  options,
  placeholder,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} className="w-full cursor-pointer text-base md:text-sm">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectGroup>
          {options.map((o) => (
            <SelectItem key={o.value} className="cursor-pointer" value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
export function Mark({ name, large = false }: { name: string; large?: boolean }) {
  const icon = brands[name as Provider]?.icon;
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-[10px] border bg-background shadow-xs",
        large ? "size-14 rounded-2xl shadow-md ring-4 ring-background/50 sm:size-20 sm:rounded-[22px]" : "size-9 rounded-lg",
        name === "Composio" && "bg-violet-500/10 text-violet-600 dark:text-violet-400",
        name === "Treg" && "bg-teal-500/10 text-teal-600 dark:text-teal-400"
      )}
    >
      {icon ? (
        <svg viewBox="0 0 24 24" className={large ? "size-8 sm:size-12" : "size-5"}>
          {icon}
        </svg>
      ) : name === "Notion" ? (
        <span className="rounded-sm border-2 border-current px-0.5 font-serif text-lg font-bold leading-none">N</span>
      ) : name === "Google Calendar" ? (
        <span className="rounded-sm border-2 border-blue-500 border-t-4 px-0.5 text-[11px] font-bold text-blue-500">31</span>
      ) : name === "Stripe" ? (
        <span className="text-xl font-black italic text-indigo-500">S</span>
      ) : name === "Gmail" ? (
        <span className="font-black text-red-500">M</span>
      ) : name === "Composio" ? (
        <Boxes size={21} />
      ) : name === "Treg" ? (
        <Triangle size={19} strokeWidth={3} />
      ) : name === "Native" ? (
        <Plug size={19} />
      ) : (
        <Layers size={18} className="text-muted-foreground" />
      )}
    </span>
  );
}
export function Status({ value }: { value: string }) {
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs", value === "Connected" ? "text-muted-foreground" : "text-warning")}
    >
      <span className={cn("size-1.5 rounded-full", value === "Connected" ? "bg-success" : "bg-warning")} />
      {value}
    </span>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-soft p-3 text-[13px] leading-5 text-warning-foreground"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <div>{children}</div>
    </div>
  );
}
export function Panel({
  title,
  subtitle,
  close,
  back,
  children,
  footer,
  mark,
}: {
  title: string;
  subtitle?: string;
  close: () => void;
  back?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  mark?: string;
}) {
  const mobile = useIsMobile();
  const body = (
    <>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-4 sm:px-6">
        {back && (
          <Button size="icon-sm" variant="ghost" aria-label="Back" onClick={back}>
            <ArrowLeft />
          </Button>
        )}
        {mark && <Mark name={mark} />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{title}</h2>
          {subtitle && <p className={muted}>{subtitle}</p>}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={close}>
          <X />
        </Button>
      </div>
      <div key={title} className="min-h-0 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
        {children}
      </div>
      {footer && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/25 px-4 py-3 sm:px-6">{footer}</div>
      )}
    </>
  );
  return mobile ? (
    <MobileSheet open title={title} description={subtitle ?? "Project connections"} body="fill" onClose={close}>
      <div className="flex min-h-0 flex-col pb-[max(0.75rem,env(safe-area-inset-bottom))] text-sm">{body}</div>
    </MobileSheet>
  ) : (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className={"flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 shadow-xl sm:max-w-lg"}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  );
}
function SpendBar({ account: a }: { account: Pick<Gateway, "spend" | "limit"> }) {
  return (
    <div className="h-1 overflow-hidden rounded-full bg-muted">
      <div
        className={cn("h-full rounded-full", a.spend >= a.limit ? "bg-warning" : "bg-foreground/55")}
        style={{ width: Math.min(100, (100 * a.spend) / a.limit) + "%" }}
      />
    </div>
  );
}
export function Budget({ account: a }: { account: Pick<Gateway, "spend" | "limit"> }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-center justify-between gap-1 text-xs tabular-nums">
        <span className="font-medium">${a.spend.toFixed(2)}</span>
        <span className="text-muted-foreground">/ ${a.limit}</span>
      </div>
      <SpendBar account={a} />
    </div>
  );
}
export function RouteSummary({
  project,
  gateway,
  service,
  method,
  former,
}: {
  project: string;
  gateway?: Gateway;
  service: string;
  method: Method;
  former?: string;
}) {
  return (
    <section className="divide-y rounded-xl border bg-muted/25 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5">
        <Mark name={method} />
        <div className="min-w-0 flex-1">
          <p className="font-medium [overflow-wrap:anywhere]">
            {method === "Native" ? "Direct to " + service : method + " · " + (gateway?.name ?? former)}
          </p>
          <p className={cn(muted, "mt-0.5")}>{method === "Native" ? project + " project" : project + " project → " + service}</p>
        </div>
        <div className="flex w-full flex-wrap items-center justify-between gap-x-2 pt-1 sm:block sm:w-auto sm:pt-0 sm:text-right">
          <p className="font-medium tabular-nums">{method === "Treg" ? "Paid calls blocked" : cost(method)}</p>
          <p className={cn(muted, "mt-0.5")}>{method === "Treg" ? "Price unavailable" : "Service fees may apply"}</p>
        </div>
      </div>
      {gateway && (
        <div className="space-y-2 px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
            <span className="text-muted-foreground">Project spend this month</span>
            <span className="tabular-nums">
              <span className="font-medium">${gateway.spend.toFixed(2)}</span> of ${gateway.limit}
            </span>
          </div>
          <SpendBar account={gateway} />
          {health(gateway) !== "Connected" && <Status value={health(gateway)} />}
        </div>
      )}
    </section>
  );
}
export function Grants({ draft, change, viewer }: { draft: Connection; change: (c: Connection) => void; viewer?: boolean }) {
  const options = scopes(draft.service);
  const fields: [keyof Pick<Connection, "read" | "native" | "events">, string, boolean][] = [
    ["native", "Show linked records in Convoy", draft.method === "Native"],
    ["read", "Allow agent reads via CLI and MCP", draft.service !== "github"],
    ["events", "Send events to automations", draft.service === "linear"],
  ];
  return (
    <div className="space-y-5">
      <FormField id="resource" label={draft.service === "linear" ? "Linear team" : "Allowed resource"}>
        <FieldSelect
          id="resource"
          value={draft.resource ?? options[0]}
          disabled={viewer}
          onChange={(resource) => change({ ...draft, resource })}
          options={options.map((value) => ({ value, label: value }))}
        />
      </FormField>
      <div className={group}>
        {fields.map(
          ([key, title, show]) =>
            show && (
              <label key={key} className={cn(row, !viewer && "cursor-pointer")}>
                <span className="flex-1">
                  <span className="block text-[13px] font-medium">{title}</span>
                </span>
                <Switch disabled={viewer} checked={draft[key]} onCheckedChange={(checked) => change({ ...draft, [key]: checked })} />
              </label>
            )
        )}
      </div>
    </div>
  );
}
