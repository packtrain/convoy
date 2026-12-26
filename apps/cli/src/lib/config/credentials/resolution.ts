import { randomUUID } from "node:crypto";
import { readConfig, withConfigLock } from "../toml.js";
import { executionIdentityOf, projectIdentity, registrationIdentity, type ProjectEnvironment } from "../../../commands/project/validators.js";
import type { Profile } from "../types.js";
import { CredentialStore } from "./store.js";
import { NATIVE_CLAUDE_KEY, claudeAuthEnv, isKeyName } from "../provider-keys.js";
import {
  credentialMutationSchema,
  type CredentialData,
  type CredentialMutation,
  type AuthDescriptor,
  type CodexAuth,
  type ClaudeAuth,
  type ClaudeKeys,
  type CursorAuth,
  type AntigravityAuth,
  type OpencodeAuth,
  type OpencodeKeys,
  type OpencodeSlot,
  OPENCODE_SLOT_LABELS,
  type Binding,
  type ManagedRuntime,
  MANAGED_RUNTIME_LABELS,
  managedRuntimeSchema,
} from "./validators.js";

type Entry = CredentialData["entries"][string];
const IAM_LAUNCHER = "Managed instance-role entries require an updated launcher. Follow the VM upgrade instructions.";
type EntryRule = { accepts: (entry: Entry) => boolean; refusal: string };
const launcherRequired = (label: string) =>
  `Managed ${label} credentials require an updated launcher. Follow the VM upgrade instructions.`;
/** Per runtime: where its bindings live, the launcher capability they need, and the entries it takes. */
const RUNTIME_BINDINGS: Record<ManagedRuntime, {
  field: "bindings" | "claudeBindings" | "cursorBindings" | "antigravityBindings"; capability?: string;
} & EntryRule> = {
  codex: {
    field: "bindings", accepts: (e) => !e.provider,
    refusal: "Codex needs a managed OpenAI, Mantle or Bedrock key.",
  },
  "claude-code": {
    field: "claudeBindings", capability: "credentials-claude-v1", accepts: (e) => !!e.aws || e.provider === "anthropic",
    refusal: "Claude Code needs a managed Anthropic, Mantle or Bedrock key.",
  },
  cursor: {
    field: "cursorBindings", capability: "credentials-cursor-v1", accepts: (e) => e.provider === "cursor",
    refusal: "Cursor needs a managed Cursor account key.",
  },
  antigravity: {
    field: "antigravityBindings", capability: "credentials-antigravity-v1", accepts: (e) => e.provider === "gemini",
    refusal: "Antigravity needs a managed Gemini API key.",
  },
};
const OPENCODE_REFUSAL = "OpenCode needs a managed OpenAI, Anthropic or Bedrock API key.";
type Granted = { secret: string; aws?: Entry["aws"] };
/** Per OpenCode provider slot: the entries it takes, its extra launcher capability, and its payload key (OS-2018, OS-2205). */
const OPENCODE_SLOTS: Record<OpencodeSlot, EntryRule & { capability?: string; key: (granted: Granted) => NonNullable<OpencodeKeys[OpencodeSlot]> }> = {
  openai: { accepts: (e) => !e.provider && !e.aws, refusal: OPENCODE_REFUSAL, key: ({ secret }) => secret },
  anthropic: { accepts: (e) => e.provider === "anthropic", refusal: OPENCODE_REFUSAL, key: ({ secret }) => secret },
  "amazon-bedrock": {
    accepts: (e) => e.aws?.provider === "bedrock" && !e.aws.auth, refusal: OPENCODE_REFUSAL, capability: "credentials-opencode-v2",
    key: ({ secret, aws }) => ({ secret, region: aws!.region }),
  },
};

function bindingDescriptor(data: CredentialData, binding: Binding): AuthDescriptor {
  if (binding.mode !== "managed") return { mode: binding.mode };
  const entry = data.entries[binding.name];
  if (!entry) throw new Error("Managed credential binding references a missing entry.");
  return { mode: entry.enabled ? "managed" : "disabled", name: binding.name, entryId: entry.id, revision: entry.current };
}

/** Claude Code's binding, native when unbound, plus its extra keys but the bound one (OS-2835). */
function claudeDescriptor(data: CredentialData, identity: string): AuthDescriptor["claude"] {
  const binding = data.claudeBindings?.[identity];
  const names = (data.claudeKeys?.[identity] ?? []).filter((name) => binding?.mode !== "managed" || name !== binding.name);
  if (!binding && !names.length) return undefined;
  const keys = names.map((name) => bindingDescriptor(data, { mode: "managed", name }));
  return { ...bindingDescriptor(data, binding ?? { mode: "native" }), ...(keys.length ? { keys } : {}) };
}

/** An unbound Codex reads as native when only another runtime is bound; both deliver nothing. */
export function authDescriptor(data: CredentialData, identity: string): AuthDescriptor | undefined {
  const codex = data.bindings[identity] && bindingDescriptor(data, data.bindings[identity]);
  const claude = claudeDescriptor(data, identity);
  const cursor = data.cursorBindings?.[identity] && bindingDescriptor(data, data.cursorBindings[identity]);
  const antigravity = data.antigravityBindings?.[identity] && bindingDescriptor(data, data.antigravityBindings[identity]);
  const slots = data.opencodeBindings?.[identity];
  const opencode = slots && Object.fromEntries(Object.entries(slots).map(([slot, name]) => [slot, bindingDescriptor(data, { mode: "managed", name })]));
  if (!claude && !cursor && !antigravity && !opencode) return codex;
  return { ...(codex ?? { mode: "native" }), ...(claude ? { claude } : {}), ...(cursor ? { cursor } : {}),
    ...(antigravity ? { antigravity } : {}), ...(opencode ? { opencode } : {}) };
}

/** The bound revision; refuses an entry the runtime cannot take, such as a hand-edited binding. Keyless entries have no secret. */
function managedGrant(data: CredentialData, current: { name?: string; revision?: number }, rule: EntryRule) {
  const entry = data.entries[current.name!];
  const revision = entry?.revisions.find((r) => r.revision === current.revision);
  if (!revision) throw new Error("Managed credential revision is missing.");
  if (!rule.accepts(entry)) throw new Error(rule.refusal);
  return { secret: revision.secret, aws: entry.aws };
}

function managedSecret(data: CredentialData, current: { name?: string; revision?: number }, rule: EntryRule): Granted {
  const { secret, aws } = managedGrant(data, current, rule);
  if (!secret) throw new Error("Managed credential revision is missing.");
  return { secret, aws };
}

type AwsPayload = { mode: "mantle" | "bedrock"; secret: string; region: string } | { mode: "mantle" | "bedrock"; region: string; auth: "iam" };
/** An AWS entry's payload, keyed or on the instance role; any other entry goes through `keyed`. */
function managedPayload<T>(data: CredentialData, current: { name?: string; revision?: number }, rule: EntryRule, keyed: (secret: string) => T): AwsPayload | T {
  const { secret, aws } = managedGrant(data, current, rule);
  if (aws?.auth) return { mode: aws.provider, region: aws.region, auth: aws.auth };
  if (!secret) throw new Error("Managed credential revision is missing.");
  return aws ? { mode: aws.provider, secret, region: aws.region } : keyed(secret);
}

type LaunchPayload = { codexAuth?: CodexAuth; claudeAuth?: ClaudeAuth; claudeKeys?: ClaudeKeys; cursorAuth?: CursorAuth; antigravityAuth?: AntigravityAuth; opencodeAuth?: OpencodeAuth };

/** What a launch delivers for `current`; pure, so the service snapshot can check capabilities. */
export function launchPayload(data: CredentialData, current: AuthDescriptor | undefined): LaunchPayload {
  const result: LaunchPayload = {};
  if (current && current.mode !== "native") {
    if (current.mode === "disabled") result.codexAuth = { mode: "disabled" };
    else {
      result.codexAuth = managedPayload(data, current, RUNTIME_BINDINGS.codex, (secret) => ({ mode: "managed", secret }));
    }
  }
  const claude = current?.claude;
  if (claude?.mode === "disabled") result.claudeAuth = { mode: "disabled" };
  else if (claude?.mode === "managed") {
    result.claudeAuth = managedPayload(data, claude, RUNTIME_BINDINGS["claude-code"], (secret) => ({ mode: "anthropic", secret }));
  }
  // A disabled binding forbids every run, so its extras stay home; a disabled extra is not offered.
  const extras = claude?.mode === "disabled" ? [] : (claude?.keys ?? []).filter((key) => key.mode === "managed");
  if (extras.length) {
    result.claudeKeys = Object.fromEntries(extras.map((key) =>
      [key.name!, managedPayload(data, key, RUNTIME_BINDINGS["claude-code"], (secret) => ({ mode: "anthropic" as const, secret }))]));
  }
  const cursor = current?.cursor;
  if (cursor?.mode === "disabled") result.cursorAuth = { mode: "disabled" };
  else if (cursor?.mode === "managed") {
    result.cursorAuth = { mode: "managed", secret: managedSecret(data, cursor, RUNTIME_BINDINGS.cursor).secret };
  }
  const antigravity = current?.antigravity;
  if (antigravity?.mode === "disabled") result.antigravityAuth = { mode: "disabled" };
  else if (antigravity?.mode === "managed") {
    result.antigravityAuth = { mode: "managed", secret: managedSecret(data, antigravity, RUNTIME_BINDINGS.antigravity).secret };
  }
  if (current?.opencode) {
    const keys = Object.fromEntries((Object.entries(current.opencode) as [OpencodeSlot, AuthDescriptor][])
      .filter(([, slot]) => slot.mode === "managed").map(([slot, bound]) => [slot, OPENCODE_SLOTS[slot].key(managedSecret(data, bound, OPENCODE_SLOTS[slot]))])) as OpencodeKeys;
    result.opencodeAuth = Object.keys(keys).length ? { mode: "managed", keys } : { mode: "disabled" };
  }
  return result;
}

/** Launcher capabilities a payload needs; direct and service launches share it. */
export function launchCapabilities({ codexAuth, claudeAuth, claudeKeys, cursorAuth, antigravityAuth, opencodeAuth }: LaunchPayload): string[] {
  const claude = [...(claudeAuth ? [claudeAuth] : []), ...Object.values(claudeKeys ?? {})];
  return [
    ...(codexAuth ? [codexAuth.mode === "mantle" || codexAuth.mode === "bedrock" ? "credentials-aws-v1" : "credentials-v1"] : []),
    ...(claude.length ? ["credentials-claude-v1"] : []),
    ...(claudeKeys ? ["credentials-claude-keys-v1"] : []),
    ...(claude.some((auth) => auth.mode === "anthropic") ? ["credentials-anthropic-v1"] : []),
    ...((codexAuth && "auth" in codexAuth) || claude.some((auth) => "auth" in auth) ? ["credentials-iam-v1"] : []),
    ...(cursorAuth ? ["credentials-cursor-v1"] : []),
    ...(antigravityAuth ? ["credentials-antigravity-v1"] : []),
    ...(opencodeAuth ? ["credentials-opencode-v1"] : []),
    ...(opencodeAuth?.mode === "managed" ? (Object.keys(opencodeAuth.keys) as OpencodeSlot[]).flatMap((slot) => OPENCODE_SLOTS[slot].capability ?? []) : []),
  ];
}

export function launchAuth(identity: string, expected?: AuthDescriptor, store = new CredentialStore()): LaunchPayload {
  const data = store.read();
  const current = authDescriptor(data, identity);
  if (JSON.stringify(current) !== JSON.stringify(expected))
    throw new Error("Managed credentials changed before launch. Reload the project.");
  return launchPayload(data, current);
}

/**
 * AWS credentials reach Codex through the OS-2105 provider path, not managed OpenAI login.
 * A managed Claude Code project offers its extra keys only, never the machine's `[keys.*]` (OS-2835).
 */
export function connectAuth<T extends { codexAuth?: CodexAuth; claudeAuth?: ClaudeAuth; claudeKeys?: ClaudeKeys }>({ codexAuth, claudeKeys, ...rest }: T) {
  const aws = codexAuth?.mode === "mantle" || codexAuth?.mode === "bedrock" ? codexAuth : undefined;
  const claudeKeyEnvs = rest.claudeAuth || claudeKeys
    ? { claudeKeyEnvs: Object.fromEntries(Object.entries(claudeKeys ?? {}).map(([name, auth]) => [name, claudeAuthEnv(auth)!])) } : {};
  return { ...rest, ...claudeKeyEnvs, ...(aws ? { codexProvider: { provider: aws.mode, ...("secret" in aws ? { token: aws.secret } : {}), region: aws.region } } : { codexAuth }) };
}

export function assertCredentialNames(data: CredentialData, legacy = readConfig().keys) {
  if (Object.keys(data.entries).some((name) => Object.hasOwn(legacy ?? {}, name)))
    throw new Error("Managed credential name conflicts with a legacy key. Rename the legacy entry before continuing.");
}

/** Refuses an entry `runtime` cannot take, or one the launcher lacks a capability for. */
function assertBindable(runtime: ManagedRuntime, bound: Entry | undefined, supports: (capability: string) => boolean) {
  const { capability, accepts, refusal } = RUNTIME_BINDINGS[runtime];
  if (capability && !supports(capability))
    throw new Error(launcherRequired(MANAGED_RUNTIME_LABELS[runtime]));
  if (bound && !accepts(bound)) throw new Error(refusal);
  if (bound?.provider === "anthropic" && !supports("credentials-anthropic-v1"))
    throw new Error("Managed Anthropic keys require an updated launcher. Follow the VM upgrade instructions.");
  if (bound?.aws?.auth && !supports("credentials-iam-v1")) throw new Error(IAM_LAUNCHER);
}

/** The bound registration's identity, refused when it isn't the expected one; a shared one needs no launcher registry. */
function bindIdentity(profile: Profile | undefined, environment: ProjectEnvironment | "shared", expected?: string): string {
  const identity = registeredIdentity(profile, environment);
  if (expected && expected !== identity) throw new Error("Project registration changed. Review its credentials again.");
  return identity;
}
function registeredIdentity(profile: Profile | undefined, environment: ProjectEnvironment | "shared"): string {
  if (environment === "shared") {
    const identity = profile?.project_mode && registrationIdentity(profile);
    if (!identity || profile.paths.length !== 1) throw new Error("Managed credentials require a registered shared project.");
    return identity;
  }
  const isolated = profile?.project_isolation;
  const registration = environment.registrations.find((r) => r.identity === isolated?.identity);
  if (
    !isolated ||
    !registration ||
    registration.status === "pending" ||
    registration.status === "removed" ||
    profile.paths.length !== 1 ||
    profile.paths[0] !== registration.path ||
    projectIdentity(profile.url, isolated.organization_id, profile.project_id, executionIdentityOf(isolated)) !== isolated.identity
  )
    throw new Error("Managed credentials require a registered isolated profile.");
  return isolated.identity;
}

/** Point `identities`' copies at the team default of `runtime`, or drop them with none; a binding not copied stays. */
function setTeamCopies(data: CredentialData, runtime: ManagedRuntime, identities: string[]): void {
  if (!identities.length && !data.teamCopies?.[runtime]) return;
  const { field } = RUNTIME_BINDINGS[runtime];
  const binding = data.teamBindings?.[runtime];
  const rest = Object.fromEntries(Object.entries(data[field] ?? {}).filter(([identity]) => !identities.includes(identity)));
  data[field] = binding ? { ...rest, ...Object.fromEntries(identities.map((identity) => [identity, binding])) } : rest;
  const { [runtime]: _previous, ...others } = data.teamCopies ?? {};
  data.teamCopies = binding && identities.length ? { ...others, [runtime]: identities } : others;
}

/** Workspaces of `runtime` that follow its team default: its copies, plus `candidates` that have no binding. */
function teamCopiesOf(data: CredentialData, runtime: ManagedRuntime, candidates: string[]): string[] {
  const bindings = data[RUNTIME_BINDINGS[runtime].field] ?? {};
  // A copy whose binding went with its workspace stays gone.
  const copies = (data.teamCopies?.[runtime] ?? []).filter((identity) => bindings[identity] || candidates.includes(identity));
  const unbound = data.teamBindings?.[runtime] ? candidates.filter((identity) => !bindings[identity]) : [];
  return [...new Set([...copies, ...unbound])];
}

/** Runtimes whose team default names an enabled key: what the service reports to Organization settings (OS-2690). */
export function teamDefaultRuntimes(data: CredentialData): ManagedRuntime[] {
  return managedRuntimeSchema.options.filter((runtime) => {
    const name = data.teamBindings?.[runtime]?.name;
    return name !== undefined && data.entries[name]?.enabled === true;
  }).sort();
}

/**
 * A team workspace starts on the team's default keys (cli-team-environments.md#model-credential), and a retry drops one
 * withdrawn since; an explicit choice on it stays. With none it has no key and refuses runs. Writes nothing when nothing changes.
 */
export function applyTeamBindings(identity: string, store = new CredentialStore()): void {
  const apply = (data: CredentialData) => {
    for (const runtime of managedRuntimeSchema.options) setTeamCopies(data, runtime, teamCopiesOf(data, runtime, [identity]));
  };
  const current = store.read();
  const next = structuredClone(current);
  apply(next);
  if (JSON.stringify(next) !== JSON.stringify(current)) store.mutate(apply);
}

/** Withdraw the team default's copies from a workspace that never registered; an explicit choice on it stays. */
export function dropTeamBindings(identity: string, store = new CredentialStore()): void {
  if (!managedRuntimeSchema.options.some((runtime) => store.read().teamCopies?.[runtime]?.includes(identity))) return;
  store.mutate((data) => {
    for (const runtime of managedRuntimeSchema.options) {
      const copies = data.teamCopies?.[runtime];
      if (!copies?.includes(identity)) continue;
      const { field } = RUNTIME_BINDINGS[runtime];
      const { [identity]: _copy, ...rest } = data[field] ?? {};
      data[field] = rest;
      data.teamCopies = { ...data.teamCopies, [runtime]: copies.filter((copy) => copy !== identity) };
    }
  });
}

/**
 * `accounted`: active identities whose running service worker holds no grant of a removed entry.
 * A shared environment runs this CLI's own worker, so no launcher capability applies. Spec: docs/specs/cli-shared-environments.md#credentials
 */
export function mutateCredentials(request: CredentialMutation, environment: ProjectEnvironment | "shared", store = new CredentialStore(), accounted: string[] = []) {
  const parsed = credentialMutationSchema.safeParse(request);
  if (!parsed.success) throw new Error("Invalid managed credential request.");
  request = parsed.data;
  const supports = (capability: string) => environment === "shared" || !!environment.capabilities?.includes(capability);
  // Config lock precedes credential lock; never hold either while stopping workers. The config lock writes into the
  // store's folder, so that folder is checked first.
  store.prepare();
  return withConfigLock((config) =>
    store.mutate((data) => {
      assertCredentialNames(data, config.keys);
      if (request.action === "bind") {
        const identity = bindIdentity(config.profiles[request.profile], environment, request.identity);
        const bound = request.binding.mode === "managed" ? data.entries[request.binding.name] : undefined;
        if (request.binding.mode === "managed" && !bound?.enabled)
          throw new Error("Managed credential is missing or disabled. Rotate it to enable a replacement.");
        if (request.runtime === "opencode") {
          if (!supports("credentials-opencode-v1"))
            throw new Error(launcherRequired(MANAGED_RUNTIME_LABELS.opencode));
          const { [identity]: slots, ...others } = data.opencodeBindings ?? {};
          if (request.binding.mode === "native") data.opencodeBindings = others;
          else if (request.binding.mode === "disabled") data.opencodeBindings = { ...others, [identity]: {} };
          else {
            const slot = (Object.keys(OPENCODE_SLOTS) as OpencodeSlot[]).find((key) => OPENCODE_SLOTS[key].accepts(bound!));
            if (!slot) throw new Error(OPENCODE_REFUSAL);
            const capability = OPENCODE_SLOTS[slot].capability;
            if (capability && !supports(capability))
              throw new Error(launcherRequired(`${MANAGED_RUNTIME_LABELS.opencode} ${OPENCODE_SLOT_LABELS[slot]}`));
            data.opencodeBindings = { ...others, [identity]: { ...slots, [slot]: request.binding.name } };
          }
          return;
        }
        // Older services expect Codex binds without `runtime`.
        const runtime = request.runtime ?? "codex";
        assertBindable(runtime, bound, supports);
        const { field } = RUNTIME_BINDINGS[runtime];
        data[field] = { ...data[field], [identity]: request.binding };
        // An explicit choice stops following the team default.
        const copies = data.teamCopies?.[runtime];
        if (copies?.includes(identity)) data.teamCopies = { ...data.teamCopies, [runtime]: copies.filter((copy) => copy !== identity) };
        return;
      }
      if (request.action === "team-bind") {
        if (environment === "shared") throw new Error("Team keys apply to team environments, which are isolated.");
        // Every team workspace without a binding of this runtime follows the default too, registered or not.
        const team = Object.values(config.profiles).flatMap((profile) => profile.project_isolation?.execution_identity ? [profile.project_isolation.identity] : []);
        if (!request.name) {
          const copies = teamCopiesOf(data, request.runtime, team);
          const { [request.runtime]: _previous, ...others } = data.teamBindings ?? {};
          data.teamBindings = others;
          setTeamCopies(data, request.runtime, copies);
          return;
        }
        const bound = Object.hasOwn(data.entries, request.name) ? data.entries[request.name] : undefined;
        if (!bound?.enabled) throw new Error("Managed credential is missing or disabled. Rotate it to enable a replacement.");
        assertBindable(request.runtime, bound, supports);
        data.teamBindings = { ...data.teamBindings, [request.runtime]: { mode: "managed" as const, name: request.name } };
        setTeamCopies(data, request.runtime, teamCopiesOf(data, request.runtime, team));
        return;
      }
      if (request.action === "extra") {
        const identity = bindIdentity(config.profiles[request.profile], environment, request.identity);
        const { [identity]: names = [], ...others } = data.claudeKeys ?? {};
        if (request.remove) {
          if (!names.includes(request.name)) throw new Error(`${request.name} is not an extra Claude Code key of this project.`);
          const rest = names.filter((name) => name !== request.name);
          data.claudeKeys = rest.length ? { ...others, [identity]: rest } : others;
          return;
        }
        const bound = Object.hasOwn(data.entries, request.name) ? data.entries[request.name] : undefined;
        if (!bound?.enabled) throw new Error("Managed credential is missing or disabled. Rotate it to enable a replacement.");
        if (!supports("credentials-claude-keys-v1")) throw new Error("Extra Claude Code keys require an updated launcher. Follow the VM upgrade instructions.");
        assertBindable("claude-code", bound, supports);
        if (!isKeyName(request.name)) throw new Error("An extra key's name has at most 64 characters, so a message can name it. Add the key under a shorter name.");
        if (request.name === NATIVE_CLAUDE_KEY) throw new Error(`${NATIVE_CLAUDE_KEY} is reserved for the project's own Claude sign-in. Add the key under another name.`);
        if (names.includes(request.name)) return;
        if (names.length >= 16) throw new Error("A project takes at most 16 extra Claude Code keys.");
        data.claudeKeys = { ...others, [identity]: [...names, request.name] };
        return;
      }
      const name = request.name;
      if (Object.hasOwn(config.keys ?? {}, name)) throw new Error("Managed credential name conflicts with a legacy key.");
      const entry = Object.hasOwn(data.entries, name) ? data.entries[name] : undefined;
      if (request.action === "add") {
        if (entry) throw new Error(entry.aws?.auth ? `Managed credential ${name} already exists and uses the instance role. Choose another name, or assign it with keys use.` : "Managed credential already exists. Use keys rotate.");
        if (request.aws?.auth && !supports("credentials-iam-v1")) throw new Error(IAM_LAUNCHER);
        if (request.aws && !supports("credentials-aws-v1"))
          throw new Error("Managed AWS credentials require an updated launcher. Follow the VM upgrade instructions.");
        if (request.provider === "anthropic" && !supports("credentials-anthropic-v1"))
          throw new Error("Managed Anthropic keys require an updated launcher. Follow the VM upgrade instructions.");
        if (request.provider === "cursor" && !supports("credentials-cursor-v1"))
          throw new Error("Managed Cursor keys require an updated launcher. Follow the VM upgrade instructions.");
        if (request.provider === "gemini" && !supports("credentials-antigravity-v1"))
          throw new Error("Managed Gemini keys require an updated launcher. Follow the VM upgrade instructions.");
        data.entries[name] = {
          ...(request.aws ? { aws: request.aws } : {}),
          ...(request.provider ? { provider: request.provider } : {}),
          id: randomUUID(),
          enabled: true,
          current: 1,
          revisions: [{ revision: 1, ...(request.secret ? { secret: request.secret } : {}), createdAt: Date.now() }],
        };
        return;
      }
      if (!entry) throw new Error("Managed credential not found.");
      if (request.action === "disable") {
        entry.enabled = false;
        return;
      }
      if (request.action === "remove") {
        const bindings = Object.values(RUNTIME_BINDINGS).flatMap(({ field }) => Object.values(data[field] ?? {}));
        if (bindings.some((b) => b.mode === "managed" && b.name === name) || Object.values(data.teamBindings ?? {}).some((b) => b?.name === name) ||
          Object.values(data.claudeKeys ?? {}).some((names) => names.includes(name)) ||
          Object.values(data.opencodeBindings ?? {}).some((slots) => Object.values(slots).includes(name)))
          throw new Error(`${name} is assigned to a project. Unassign it before deleting.`);
        const running = environment === "shared" ? undefined : environment.registrations.find((r) => r.active && !accounted.includes(r.identity));
        if (running) throw new Error(`Project ${running.path} is running and may still hold ${name}. Stop it before deleting.`);
        delete data.entries[name];
        return;
      }
      if (request.action === "rollback") {
        if (!entry.revisions.some((r) => r.revision === request.revision)) throw new Error("Managed credential revision not retained.");
        entry.current = request.revision;
        return;
      }
      // Rotate is the only way to re-enable an entry, so a keyless one re-enables without a revision (OS-2732).
      if (entry.aws?.auth) {
        if (request.secret) throw new Error(`Managed credential ${name} uses the instance role and stores no key.`);
        if (entry.enabled) throw new Error(`Managed credential ${name} is already enabled. It uses the instance role, so it has no key to rotate.`);
        entry.enabled = true;
        return;
      }
      if (!request.secret) throw new Error("Managed credential rotation needs the replacement key.");
      if (entry.revisions.length >= 32)
        throw new Error("Managed credential revision limit reached. Stop workers, unassign and recreate the entry.");
      entry.current = Math.max(...entry.revisions.map((r) => r.revision)) + 1;
      entry.revisions.push({ revision: entry.current, secret: request.secret, createdAt: Date.now() });
      entry.enabled = true;
    })
  );
}
