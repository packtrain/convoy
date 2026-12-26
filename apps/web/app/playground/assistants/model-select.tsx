import { useState } from "react";
import { Check, ChevronDown, Brain, Box, Laptop, LockKeyhole, Monitor, Server, Cpu } from "lucide-react";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import {
  SheetMenu,
  SheetMenuItem,
  SheetMenuLabel,
  SheetMenuSeparator,
} from "@/components/blocks/mobile/mobile-sheet-menu";
import { getCliEffortOptions } from "@/lib/cli-runtime-ui/registry";
import ClaudeIcon from "@/components/icons/claude-color";
import OpenAIIcon from "@/components/icons/openai";
import { cn } from "@/lib/utils";
import { models, type Model, type Assistant, type Chat } from "./assistant";

const profiles = [
  { id: "MacBook Pro", icon: Laptop },
  { id: "Workstation", icon: Monitor },
  { id: "Dev server", icon: Server },
];

function available(provider?: Model["cli"]) {
  return models.filter((item) => !provider || item.cli === provider);
}
function efforts(model: Model) {
  return getCliEffortOptions(model.cli, { cliModel: model.id });
}
export function validEffort(model: Model, value?: string) {
  return efforts(model).find((item) => item.value === value)?.value ?? "default";
}
function Provider({ model }: { model: Model }) {
  const Icon = model.cli === "codex" ? OpenAIIcon : ClaudeIcon;
  return <Icon className="size-4 shrink-0" />;
}

const trigger =
  "cursor-pointer border-transparent shadow-none hover:bg-muted dark:bg-transparent dark:hover:bg-muted";
export function Defaults({
  profile,
  onProfile,
  model,
  effort,
  provider,
  onChange,
}: {
  profile: string;
  onProfile?: (profile: string) => void;
  model: Model;
  effort?: string;
  provider?: Model["cli"];
  onChange: (model: Model, effort: string) => void;
}) {
  return (
    <div className="grid gap-1 text-sm [&>div]:flex [&>div]:min-h-9 [&>div]:items-center [&>div]:justify-between [&>div]:gap-2 [&>div>span:first-child]:flex [&>div>span:first-child]:items-center [&>div>span:first-child]:gap-2 [&>div>span:first-child]:text-muted-foreground">
      <div>
        <span>
          <Box className="size-4" />
          Profile
        </span>
        {onProfile ? (
          <Select value={profile} onValueChange={onProfile}>
            <SelectTrigger aria-label="Environment profile" className={trigger}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end" className="min-w-52">
              {profiles.map(({ id, icon: Icon }) => (
                <SelectItem key={id} value={id}>
                  <Icon />
                  {id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="flex items-center gap-2 pr-2" title="The profile is fixed at creation">
            {profile}
            <LockKeyhole className="size-3.5 text-muted-foreground" />
          </span>
        )}
      </div>
      <div>
        <span>
          <Cpu className="size-4" />
          Model
        </span>
        <Select
          value={model.id}
          onValueChange={(id) => {
            const next = available(provider).find((m) => m.id === id);
            if (next) onChange(next, validEffort(next, effort));
          }}
        >
          <SelectTrigger aria-label="Default model" className={trigger}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end" className="min-w-52">
            {available(provider).map((m) => (
              <SelectItem key={m.id} value={m.id}>
                <Provider model={m} />
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <span>
          <Brain className="size-4" />
          Reasoning effort
        </span>
        <Select value={validEffort(model, effort)} onValueChange={(value) => onChange(model, value)}>
          <SelectTrigger aria-label="Default reasoning effort" className={trigger}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end" className="min-w-48">
            {efforts(model).map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

export function RunPicker({
  assistant,
  model,
  effort,
  change,
}: {
  assistant: Assistant;
  model: Model;
  effort: string;
  change: (patch: Partial<Chat>) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = efforts(model);
  const effortLabel = options.find((o) => o.value === effort)?.label;
  const changed = model !== assistant.model || effort !== validEffort(assistant.model, assistant.effort);
  return (
    <SheetMenu
      open={open}
      onOpenChange={setOpen}
      title="Next run"
      description="Choose a model and reasoning effort for one run."
      align="start"
      contentClassName="w-60"
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          title={model.label + " · " + effortLabel}
          aria-label="Model and effort for next run"
          className={cn("min-w-0 shrink gap-2", changed && "text-info")}
        >
          <Provider model={model} />
          <span className="min-w-0 truncate">
            {model.label}
            {effort !== "default" && <span className="text-muted-foreground"> {effortLabel}</span>}
          </span>
          <ChevronDown className="size-3 opacity-50" />
        </Button>
      }
    >
      <SheetMenuLabel>Model for next run</SheetMenuLabel>
      {available(assistant.messages[0]?.model.cli).map((item) => (
        <SheetMenuItem
          key={item.id}
          onClick={() => {
            change({
              nextModel: item === assistant.model ? undefined : item,
              nextEffort: validEffort(item, effort),
            });
            setOpen(false);
          }}
        >
          <Provider model={item} />
          {item.label}
          {item === assistant.model && <span className="text-xs text-muted-foreground">Default</span>}
          {item === model && <Check className="ml-auto" />}
        </SheetMenuItem>
      ))}
      <SheetMenuSeparator />
      <SheetMenuLabel>Reasoning effort</SheetMenuLabel>
      {options.map((item) => (
        <SheetMenuItem
          key={item.value}
          onClick={() => {
            change({ nextEffort: item.value });
            setOpen(false);
          }}
        >
          {item.label}
          {item.value === effort && <Check className="ml-auto" />}
        </SheetMenuItem>
      ))}
    </SheetMenu>
  );
}
