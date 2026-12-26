import { password } from "@inquirer/prompts";
import { secretSchema } from "./validators.js";

/** Reads a secret from a variable, stdin or a masked prompt. Never from an argument, which shells keep. */
export async function readSecret(options: { fromEnv?: string; stdin?: boolean }, message: string): Promise<string> {
  if (options.fromEnv && options.stdin) throw new Error("Pass --from-env or --stdin, not both.");
  let secret: string;
  if (options.fromEnv) secret = process.env[options.fromEnv] ?? "";
  else if (options.stdin) {
    let buffer = "";
    for await (const chunk of process.stdin) {
      buffer += chunk.toString();
      if (Buffer.byteLength(buffer) > 4098) throw new Error("Key input is too large.");
    }
    secret = buffer;
  } else {
    if (!process.stdin.isTTY) throw new Error("Use --stdin or --from-env for non-interactive key input.");
    secret = await password({ message, mask: "*" });
  }
  const parsed = secretSchema.safeParse(secret);
  if (!parsed.success) throw new Error("Key input must be a nonempty single line of at most 4096 characters.");
  return parsed.data;
}
