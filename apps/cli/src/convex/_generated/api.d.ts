// A file, not a symlink, so a Windows checkout builds (OS-2982). Loose on purpose, like the old link:
// it never resolved the web modules. The backend validates every argument.
import type { AnyApi } from "convex/server";
export declare const api: AnyApi;
export declare const internal: AnyApi;
export declare const components: AnyApi;
