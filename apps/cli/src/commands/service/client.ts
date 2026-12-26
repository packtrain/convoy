import { REGISTRATION_CHANGED, ServiceCompatibilityError, ServiceEndpointError, ServiceUnavailableError, ServiceRejectedError, ServiceTransportError } from "./errors.js";
import { randomUUID } from "node:crypto";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { readPipeEndpoint, servicePaths } from "./paths.js";
import { frameParser, pipeHandshake } from "./parsers.js";
import { FRAME_LIMIT, RESPONSE_LIMIT, responseSchema, type ServiceRequest, type ServiceResponse } from "./validators.js";

let transport: (() => Duplex) | undefined;
export function configureServiceTransport(factory?: () => Duplex) { transport = factory; }
/** Unsafe or unreadable state is an endpoint error: retrying won't fix it, and its message names the path. */
export function localEndpoint(home?: string): string {
  try { return servicePaths(home, false).socket; }
  catch (error) { throw new ServiceEndpointError(error instanceof Error ? error.message : "Unsafe service state."); }
}
export const serviceEndpoint = (): string | Duplex => transport ? transport() : localEndpoint();

type Operation = Omit<ServiceRequest, "v" | "id">;
/** A project as the user saw it when they confirmed a change to it. */
export type ConfirmedProject = { profile: string; identity?: string };

const UNAVAILABLE = "Service unavailable. Run convoy service start -b.";

/** Windows: the pipe a private endpoint record names, once the service proved it holds the record's key. Spec: docs/specs/cli-windows.md#service-control */
export async function openPipe(record: string, signal?: AbortSignal): Promise<Socket> {
  let endpoint;
  try { endpoint = readPipeEndpoint(record); }
  catch { throw new ServiceEndpointError(`Unsafe or invalid service endpoint record ${record}. End the service's node process, then start it with convoy service start -b.`); }
  if (!endpoint) throw new ServiceUnavailableError(UNAVAILABLE);
  if (signal?.aborted) throw new Error("Service client detached.");
  const socket = connect(endpoint.pipe);
  // A busy pipe can hold the connect; an abort or 10 s ends the wait.
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: Error) => { clearTimeout(timer); signal?.removeEventListener("abort", aborted); socket.off("connect", connected); socket.off("error", settle); if (error) reject(error); else resolve(); };
    const connected = () => settle();
    const aborted = () => settle(Object.assign(new Error("Service client detached."), { code: "ABORTED" }));
    const timer = setTimeout(() => settle(Object.assign(new Error("The service didn't answer within 10 seconds."), { code: "ETIMEDOUT" })), 10000);
    socket.once("connect", connected); socket.once("error", settle);
    signal?.addEventListener("abort", aborted, { once: true });
  }).catch((error: NodeJS.ErrnoException) => {
    socket.destroy();
    if (error.code === "ABORTED") throw error;
    // Busy, not stopped: callers change the files themselves only when no service runs.
    if (error.code === "ETIMEDOUT") throw new ServiceTransportError(error.message);
    throw ["ENOENT", "ECONNREFUSED"].includes(error.code ?? "") ? new ServiceUnavailableError(UNAVAILABLE) : new Error("Cannot reach service control socket. Check permissions.");
  });
  // The service sends nothing unasked after its proof, so leftover bytes are not the service.
  if ((await pipeHandshake(socket, Buffer.from(endpoint.key, "hex"), "client", signal)).length) {
    socket.destroy();
    throw new Error("Invalid service response. Check that client and service versions match.");
  }
  return socket;
}

export class ServiceClient {
  private readonly socket: Duplex;
  private connected = false;
  private ended = false;
  private epoch?: string;
  hello?: ServiceResponse;
  private heartbeat?: ReturnType<typeof setTimeout>;
  private readonly pending = new Map<string, { resolve: (value: ServiceResponse) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly listeners = new Map<string, (event: ServiceResponse) => void>();
  private finish!: (error?: Error) => void;
  readonly closed = new Promise<Error | undefined>(resolve => { this.finish = resolve; });

  private constructor(socketPath: string | Duplex) {
    this.socket = typeof socketPath === "string" ? connect(socketPath) : socketPath;
    this.connected = typeof socketPath !== "string";
    this.socket.once("connect", () => { this.connected = true; });
    this.socket.on("error", (error: NodeJS.ErrnoException) => this.fail(error instanceof ServiceTransportError ? error : !this.connected && ["ENOENT", "ECONNREFUSED"].includes(error.code ?? "")
      ? new ServiceUnavailableError(UNAVAILABLE)
      : new Error("Cannot reach service control socket. Check permissions.")));
    this.socket.on("close", () => this.fail(new Error("Service response lost; operation outcome is unknown. Inspect state and request outcome before retrying.")));
    const parse = frameParser(RESPONSE_LIMIT, value => {
      if (this.ended) return;
      const parsed = responseSchema.safeParse(value);
      if (!parsed.success) { this.fail(new Error("Invalid service response. Check that client and service versions match.")); return; }
      const response = parsed.data;
      this.watchHeartbeat();
      const pending = this.pending.get(response.id);
      if (!response.ok) {
        const error = new ServiceRejectedError(response.error ?? "Service rejected the request.");
        if (pending) { clearTimeout(pending.timer); this.pending.delete(response.id); pending.reject(error); }
        else this.fail(error);
        return;
      }
      if (response.event) {
        try { this.listeners.get(response.id)?.(response); }
        catch (error) { this.fail(error instanceof Error ? error : new Error("Service event consumer failed.")); return; }
      }
      if (pending && (!response.event || response.event === "snapshot")) {
        clearTimeout(pending.timer); this.pending.delete(response.id); pending.resolve(response);
      }
    }, () => this.fail(new Error("Invalid service response. Frame limit or JSON framing failed.")));
    this.socket.on("data", parse); this.socket.on("end", () => parse.end());
  }

  static async open(socketPath: string | Duplex, signal?: AbortSignal): Promise<ServiceClient> {
    const client = new ServiceClient(typeof socketPath === "string" && process.platform === "win32" ? await openPipe(socketPath, signal) : socketPath);
    const abort = () => client.close(new Error("Service client detached."));
    signal?.addEventListener("abort", abort, { once: true });
    void client.closed.then(() => signal?.removeEventListener("abort", abort));
    if (signal?.aborted) abort();
    try {
      const hello = await client.request({ op: "hello" });
      if (!hello.epoch || !hello.capabilities?.includes("attach-v1")) throw new ServiceCompatibilityError("Invalid service response. Restart the service with a matching CLI.");
      client.epoch = hello.epoch;
      client.hello = hello;
      return client;
    } catch (error) {
      client.close();
      if (error instanceof Error && error.message === "Invalid version 1 service request.") {
        throw new ServiceCompatibilityError("Incompatible running service. Stop it with the previous CLI, then restart it with this CLI using convoy service start -b.");
      }
      throw error;
    }
  }

  request(operation: Operation, id: string = randomUUID()): Promise<ServiceResponse> {
    if (this.ended) return Promise.reject(new Error("Service connection closed. Inspect operation outcome before retrying."));
    if (this.pending.size >= 8 || this.pending.has(id)) return Promise.reject(new Error("Client already has pending requests."));
    const frame = JSON.stringify({ ...operation, epoch: operation.epoch ?? this.epoch, v: 1, id }) + "\n";
    if (Buffer.byteLength(frame) > FRAME_LIMIT) return Promise.reject(new Error("Service request exceeds frame limit."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error(`Service response lost; operation outcome is unknown. Request ID: ${id}. Inspect state before retrying.`)), 40000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(frame);
    });
  }

  async subscribe(operation: Omit<Operation, "op">, receive: (event: ServiceResponse) => void): Promise<void> {
    if (this.listeners.size) throw new Error("Connection already has a subscription.");
    const id = randomUUID();
    this.listeners.set(id, receive);
    try { await this.request({ ...operation, op: "subscribe" }, id); this.watchHeartbeat(); }
    catch (error) { this.listeners.delete(id); this.watchHeartbeat(); throw error; }
  }

  get isClosed() { return this.ended; }
  /** Whether the service refuses a change meant for another registration under the same key. */
  get checksIdentity() { return Boolean(this.hello?.capabilities?.includes("project-identity-v1")); }
  /**
   * The project fields of a change, for the registration the user confirmed; rejects when another one has its key.
   * An older service can only be asked right before the change, which leaves a gap of one request.
   */
  async confirmed({ profile, identity }: ConfirmedProject): Promise<Pick<Operation, "profile" | "identity">> {
    if (identity && this.checksIdentity) return { profile, identity };
    const named = identity ? (await this.request({ op: "status" })).profiles?.filter(p => p.profile === profile) : undefined;
    if (!named?.length || named.some(p => p.identity !== identity)) throw new ServiceRejectedError(REGISTRATION_CHANGED);
    return { profile };
  }
  /** Reloads each confirmed project, stopping its work. Returns those another registration replaced, those still pending, and the status after. */
  async reload(projects: ConfirmedProject[]): Promise<{ changed: string[]; pending: string[]; status: ServiceResponse }> {
    const changed: string[] = [], reloaded: ConfirmedProject[] = [];
    for (const project of projects) {
      try { await this.request({ op: "reconcile", interrupt: true, ...await this.confirmed(project) }); reloaded.push(project); }
      catch (error) { if (!(error instanceof ServiceRejectedError) || error.message !== REGISTRATION_CHANGED) throw error; changed.push(project.profile); }
    }
    const status = await this.request({ op: "status" });
    const pending = reloaded.filter(({ identity }) => !status.profiles?.some(p => p.identity === identity && !p.pending)).map(p => p.profile);
    return { changed, pending, status };
  }

  close(error?: Error) { this.fail(error); }
  private watchHeartbeat() {
    clearTimeout(this.heartbeat);
    if (this.listeners.size && !this.ended) this.heartbeat = setTimeout(() => this.fail(new Error("Service heartbeat timed out after 15 seconds. Reconnect to inspect current state.")), 15000);
  }
  private fail(error?: Error) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.heartbeat);
    this.socket.destroy();
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer);
      const Failure = error instanceof ServiceTransportError ? ServiceTransportError : Error;
      // Before hello nothing was sent, so a request ID would only add noise.
      request.reject(error && !(error instanceof ServiceUnavailableError) && !(error instanceof ServiceTransportError && !this.epoch)
        ? new Failure(`${error.message} Request ID: ${id}; service epoch: ${this.epoch ?? "not negotiated"}.`)
        : error ?? new Error("Service client detached."));
    }
    this.pending.clear(); this.listeners.clear(); this.finish(error);
  }
}

export async function serviceRequest(socketPath: string | Duplex, operation: Operation): Promise<ServiceResponse> {
  const client = await ServiceClient.open(socketPath);
  try {
    if (operation.op === "project.configure" && !client.hello?.capabilities?.includes("project-configure-v1")) {
      throw new ServiceCompatibilityError("This service cannot change project settings. Stop it, then start it with this CLI using convoy service start -b.");
    }
    const response = await client.request(operation);
    if ((operation.op === "status" && (!response.profiles || !response.pid || response.stopping === undefined)) ||
        (operation.op === "logs" && (!response.entries || response.cursor === undefined || response.gap === undefined)) ||
        (["project.add", "project.remove", "project.configure", "reconcile", "credentials.mutate"].includes(operation.op) && response.applied === undefined)) {
      throw new Error("Invalid service response. Check that client and service versions match.");
    }
    return response;
  } finally { client.close(); }
}
