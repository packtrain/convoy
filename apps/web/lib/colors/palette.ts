/**
 * Default palette - the smaller selection, one shade per color.
 */
export const DEFAULT_COLOR_PALETTE = [
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#84cc16", // lime
  "#22c55e", // green
  "#14b8a6", // teal
  "#06b6d4", // cyan
  "#3b82f6", // blue
  "#6366f1", // indigo
  "#8b5cf6", // violet
  "#ec4899", // pink
] as const;

/**
 * Extended palette - includes more shades and colors for picker surfaces that
 * explicitly opt into a larger selection.
 */
export const EXTENDED_COLOR_PALETTE = [
  // Light row
  "#fca5a5", // light red
  "#fdba74", // light orange
  "#fde047", // light yellow
  "#86efac", // light green
  "#5eead4", // light teal
  "#93c5fd", // light blue
  "#c4b5fd", // light purple
  "#f9a8d4", // light pink
  // Base row
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#22c55e", // green
  "#14b8a6", // teal
  "#3b82f6", // blue
  "#8b5cf6", // purple
  "#ec4899", // pink
  // Dark row
  "#b91c1c", // dark red
  "#c2410c", // dark orange
  "#a16207", // dark yellow
  "#15803d", // dark green
  "#0f766e", // dark teal
  "#1d4ed8", // dark blue
  "#6d28d9", // dark purple
  "#be185d", // dark pink
] as const;

// Pickers offer the extended palette. Default-palette colors stay valid because older projects store them.
export const PROJECT_COLOR_PALETTE = [...new Set([...EXTENDED_COLOR_PALETTE, ...DEFAULT_COLOR_PALETTE])];
export const TASK_LIST_COLOR_PALETTE = EXTENDED_COLOR_PALETTE;
export const AGENT_COLOR_PALETTE = EXTENDED_COLOR_PALETTE;

const COLOR_NAMES: Record<(typeof PROJECT_COLOR_PALETTE)[number], string> = {
  "#ef4444": "Red",
  "#f97316": "Orange",
  "#eab308": "Yellow",
  "#84cc16": "Lime",
  "#22c55e": "Green",
  "#14b8a6": "Teal",
  "#06b6d4": "Cyan",
  "#3b82f6": "Blue",
  "#6366f1": "Indigo",
  "#8b5cf6": "Purple",
  "#ec4899": "Pink",
  "#fca5a5": "Light red",
  "#fdba74": "Light orange",
  "#fde047": "Light yellow",
  "#86efac": "Light green",
  "#5eead4": "Light teal",
  "#93c5fd": "Light blue",
  "#c4b5fd": "Light purple",
  "#f9a8d4": "Light pink",
  "#b91c1c": "Dark red",
  "#c2410c": "Dark orange",
  "#a16207": "Dark yellow",
  "#15803d": "Dark green",
  "#0f766e": "Dark teal",
  "#1d4ed8": "Dark blue",
  "#6d28d9": "Dark purple",
  "#be185d": "Dark pink",
};

/** A palette color as a screen reader says it; any other stays a hex value. */
export const colorName = (color: string): string => (COLOR_NAMES as Partial<Record<string, string>>)[color] ?? color;
