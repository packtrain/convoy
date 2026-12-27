import type { Credential } from "@convoy/integrations";
import { ConvexError } from "convex/values";
import { env } from "../../_generated/server";
import type { SealedCredential } from "../../lib/contracts/integrations";

import { errors } from "../errors";
const encoder = new TextEncoder();
const unavailable = errors.credential;

/** In hex. */
export async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readKey(id?: string) {
  const keys: Record<string, string> = JSON.parse(env.CONNECTOR_KEYS ?? "{}");
  const current = Object.keys(keys)[0];
  const keyId = id ?? current;
  const raw = Uint8Array.from(atob(keys[keyId]), (char) => char.charCodeAt(0));
  if (raw.length !== 32) throw new ConvexError(unavailable);
  return { keyId, raw, current };
}

/** Whether this deployment still has the key a credential was sealed with. */
export function hasKey(id: string) {
  try {
    return !!readKey(id);
  } catch {
    return false;
  }
}

async function loadKey(id?: string) {
  const { keyId, raw, current } = readKey(id);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { keyId, key, current };
}

export async function hasCurrentKey() {
  return loadKey().then(() => true, () => false);
}

export async function seal(credential: Credential, binding: string): Promise<SealedCredential> {
  try {
    const { keyId, key } = await loadKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(binding) },
      key,
      encoder.encode(JSON.stringify(credential))
    );
    return { keyId, iv: iv.buffer, ciphertext };
  } catch {
    throw new ConvexError(unavailable);
  }
}

export async function openCredential(sealed: SealedCredential, binding: string) {
  try {
    const { key, current } = await loadKey(sealed.keyId);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.iv, additionalData: encoder.encode(binding) },
      key,
      sealed.ciphertext
    );
    const credential: Credential = JSON.parse(new TextDecoder().decode(plain));
    return { credential, rewrap: current !== sealed.keyId };
  } catch {
    throw new ConvexError(unavailable);
  }
}
