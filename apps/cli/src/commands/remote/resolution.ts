import { BlockList, isIP } from "node:net";
import { environmentExists } from "../environment/paths.js";
import { readRemotes } from "./paths.js";
import type { Remote } from "./validators.js";

let target: Remote | undefined;
/** The `--remote` target of a `keys` command; keys then never touch host storage. */
export function setTargetRemote(remote?: Remote) { target = remote; }
export function targetRemote() { return target; }

/** The option a `--target` name stands for. Spec: docs/specs/cli-remote.md#one-target-flag-cli-01200-os-2215 */
export function targetOption(name: string): "environment" | "remote" {
  const remote = readRemotes().some(value => value.name === name), environment = environmentExists(name);
  if (remote && environment) throw new Error(`${name} is both a managed environment and a remote. Use --env ${name} or --remote ${name}.`);
  if (!remote && !environment) throw new Error(`No environment or remote named ${name}. Create one with convoy run --env ${name} or convoy remote add ${name} --host <ssh-destination>.`);
  return remote ? "remote" : "environment";
}

const TAILNET = new BlockList();
TAILNET.addSubnet("100.64.0.0", 10, "ipv4");
TAILNET.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

/** Whether an SSH destination names a Tailscale address or MagicDNS name. Spec: docs/specs/cli-remote.md#tailscale-targets-cli-02330-os-2786 */
export function isTailnet(destination: string) {
  const uri = destination.startsWith("ssh://");
  let host = (uri ? destination.slice(6).split("/")[0] : destination).replace(/^.*@/, "");
  host = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : uri ? host.replace(/:\d*$/, "") : host;
  host = host.split("%")[0].toLowerCase().replace(/\.$/, "");
  const family = isIP(host);
  // BlockList matches ::ffff:-mapped IPv4 against the IPv4 subnet.
  return family ? TAILNET.check(host, family === 4 ? "ipv4" : "ipv6") : host.endsWith(".ts.net");
}

export const remoteTransport = (remote: Remote) => isTailnet(remote.host) ? "ssh · Tailscale" : "ssh";
