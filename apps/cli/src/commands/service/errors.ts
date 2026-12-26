/** Only intentional, credential-free diagnostics cross the startup channel. */
export class ServiceStartupError extends Error {}

export function startupFailure(error: unknown): string {
  return error instanceof ServiceStartupError ? error.message :
    "Service startup failed. Check project list, config.toml, launcher setup and private HOME permissions.";
}

export class ServiceUnavailableError extends Error {}

/** Only exact, intentional backend diagnostics may use this error. */
export class ServiceOperationError extends Error {}

export class ServiceCompatibilityError extends Error {
  override name = "ServiceCompatibilityError";
}

export class ServiceRejectedError extends Error {
  override name = "ServiceRejectedError";
}

/** A transport diagnostic, such as an SSH failure, that clients show verbatim. */
export class ServiceTransportError extends Error {}

/** The request may have been carried out: the connection ended, or ran out of time, before its reply. */
export class ServiceReplyLostError extends ServiceTransportError {}

/** The service's refusal when a named project is no longer the registration the caller confirmed. */
export const REGISTRATION_CHANGED = "Project registration changed. Inspect status and confirm again.";

/** The SSH host answered, but its Convoy service isn't running. */
export class RemoteServiceUnavailableError extends ServiceTransportError {}

/** Windows: an endpoint record that can't be trusted, or a pipe that failed the handshake; retrying won't help. */
export class ServiceEndpointError extends Error {}
