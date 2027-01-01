import type { Resource } from "./index.ts";

// What a service behind a gateway has to declare. See docs/specs/connectors.md#the-catalog.

/**
 * `rejected` means nothing ran, or it ran and failed. `uncertain` means Convoy can't tell, so never repeat it.
 * With the others nothing ran: the tool isn't marked read-only (`unmarked`), costs money (`paid`) or left the pinned version (`gone`),
 * or Composio couldn't be asked about it (`unchecked`). `large` is an answer too big to read.
 */
export type GatewayFailure = "credential" | "rejected" | "uncertain" | "unmarked" | "paid" | "gone" | "unchecked" | "large";

export class GatewayError extends Error {
  readonly reason: GatewayFailure;
  /** The gateway's own words for why it refused, for a person. */
  readonly said: string | null;
  /** It gets too many requests, so asking again later helps. */
  readonly isBusy: boolean;
  constructor(reason: GatewayFailure, message: string, { said = null, isBusy = false }: { said?: string | null; isBusy?: boolean } = {}) {
    super(message);
    this.reason = reason;
    this.said = said;
    this.isBusy = isBusy;
  }
}

/** The upstream authorization one connection uses, and the user it was created for. A service without sign-in has no account. */
export type GatewayBinding = { accountId?: string; userId: string };
/** Calls one gateway tool once. An error is the service's own answer. `unclear`: the service timed out or broke, so the call may have worked. */
export type GatewayTool = (slug: string, input: Fields) => Promise<{ data: unknown } | { error: unknown; unclear?: boolean }>;
/** The verified external account behind a sign-in, and what in it can be granted. */
export type Workspace = { identity: Resource; resources: Resource[] };

export interface GatewayOperation<Output> {
  description: string;
  parse(input: unknown): Record<string, string>;
  /** Null when the item doesn't exist or is outside the granted resource. The caller can't tell which. */
  read(call: GatewayTool, grant: { identityId: string; resourceId: string }, input: Record<string, string>): Promise<Output | null>;
}

export interface GatewayService<Output = unknown> {
  toolkit: string;
  /** The tool version the operations were reviewed against. */
  version: string;
  /** Everything a sign-in may ask for. Read-only. */
  scopes: readonly string[];
  /** The answer when an operation returns null. */
  missing: string;
  workspace(call: GatewayTool): Promise<Workspace>;
  operations: Record<string, GatewayOperation<Output>>;
}

export type Fields = Record<string, unknown>;
export const invalid = () => new GatewayError("rejected", "Unexpected gateway response");

export function fields(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as Fields;
}

export function list(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map(fields);
}

export function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw invalid();
  return value;
}

export const optional = (value: unknown) => (typeof value === "string" ? value : null);
export const optionalName = (value: unknown) => (value ? optional(fields(value).name) : null);

/** Tool output isn't documented, so it may be JSON text. */
export function parsed(value: unknown): unknown {
  try {
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    throw invalid();
  }
}

export function noInput(input: unknown): Record<string, string> {
  if (input !== undefined && (typeof input !== "object" || input === null || Object.keys(input).length > 0))
    throw new GatewayError("rejected", "This operation takes no input");
  return {};
}

/** Reads `issue` from the input when it has the service's format. */
export function issueInput(format: RegExp, example: string) {
  return (input: unknown): Record<string, string> => {
    const issue = typeof input === "object" && input !== null && "issue" in input ? input.issue : undefined;
    if (typeof issue !== "string" || !format.test(issue))
      throw new GatewayError("rejected", `Pass the issue ID as input, such as {"issue":"${example}"}`);
    return { issue };
  };
}
