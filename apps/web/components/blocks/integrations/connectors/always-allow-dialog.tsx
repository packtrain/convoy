import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";

type AlwaysAllowDialogProps = {
  /** The connection's name. */
  connection: string;
  /** The one tool. Without it, all of them. */
  tool?: { name: string; destructive: boolean };
  /** How many of all tools can delete. They keep asking unless the admin includes them. */
  deleting?: number;
  /** What else the choice does. */
  note?: string;
  confirm: (destructive: boolean) => void;
  cancel: () => void;
};

/** Asks an admin before changes run without anyone's approval (docs/specs/connectors.md#ask-run-or-refuse). */
export function AlwaysAllowDialog({ connection, tool, deleting = 0, note, confirm, cancel }: AlwaysAllowDialogProps) {
  const [included, include] = useState(false);
  return (
    <ConfirmDialog
      open
      size="md"
      dialogContentClassName="[overflow-wrap:anywhere]"
      title={tool ? `Always allow “${tool.name}”?` : "Always allow all tools?"}
      description={`Agents in this workspace will make ${tool ? "these changes" : "changes"} in ${connection} without asking anyone. In threads that an automation starts, they still ask.${note ? ` ${note}` : ""}`}
      onClose={cancel}
      confirm={{ label: "Always allow", onClick: () => confirm(tool ? tool.destructive : included) }}
    >
      {tool?.destructive && <p className="pt-2 text-sm font-medium">This tool can delete or overwrite data.</p>}
      {deleting > 0 && (
        <label className="flex cursor-pointer items-start gap-2 pt-2 text-sm">
          <Checkbox className="mt-0.5" checked={included} onCheckedChange={(checked) => include(checked === true)} />
          {deleting === 1 ? "Include the tool that can delete or overwrite data. Otherwise it asks first." : `Include the ${deleting} tools that can delete or overwrite data. Otherwise they ask first.`}
        </label>
      )}
    </ConfirmDialog>
  );
}
