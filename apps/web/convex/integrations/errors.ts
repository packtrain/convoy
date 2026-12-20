export const errors = {
  unavailable: "Connection unavailable",
  disabled: "Reference connector disabled",
  name: "Enter a name up to 80 characters",
  duplicate: "Choose another name",
  limit: "Connection limit reached",
  resources: "Select valid resources",
  stale: "The grant changed. Reopen Edit to see the current selection.",
  missing: "Choose a connection ID from the project's connection list",
  unknown: "Unknown operation",
  denied: "Resource not granted",
  credential: "Connector credential unavailable. Restore the key or rotate the credential.",
  provider: "Connector read failed",
} as const;
