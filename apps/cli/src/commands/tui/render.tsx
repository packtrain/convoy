import { render } from "ink";
import { App } from "./app.js";
import type { Connection } from "./resolution.js";
import { Browser } from "./workflow.js";
import { trackingOff } from "./mouse.js";
import { keepRawMode } from "../update/prompts.js";

export async function run(targets: Connection[], selected = 0, localPackage?: string) {
  let handoff: { operation: (signal: AbortSignal) => Promise<void>; resolve(): void; reject(error: unknown): void } | undefined;
  let stopped = false;
  let leaveRawMode = async () => {};
  const abort = new AbortController();
  // Alternate screen: no scrollback while the TUI runs; leaving restores the shell screen. App turns the mouse on;
  // leaving turns it off on exit and before a handoff too, so the shell never receives mouse reports.
  // Leaving it crashes Windows' own conhost, so only Windows Terminal gets it there. Spec: docs/specs/cli-windows.md#local-in-the-tui
  const plain = process.platform === "win32" && (!process.env.WT_SESSION || process.env.TERM_PROGRAM === "vscode");
  // Scrolls the shell's or a handoff's output into scrollback first, where the alternate screen would leave it.
  const scroll = () => "\n".repeat(process.stdout.rows ?? 24), clear = "\u001b[H\u001b[J";
  let alternate = false;
  const enterScreen = () => { if (!alternate) process.stdout.write(plain ? scroll() + clear : "\u001b[?1049h\u001b[H"); alternate = true; };
  const leaveScreen = () => { if (alternate) process.stdout.write(`${process.stdout.isTTY ? trackingOff : ""}${plain ? clear : "\u001b[?1049l"}`); alternate = false; };
  const browser = new Browser(targets, selected, operation => new Promise((resolve, reject) => {
    handoff = { operation, resolve, reject };
    // Ink leaves raw mode as it unmounts, before its reader stops.
    leaveRawMode = keepRawMode();
    instance.unmount();
  }));
  browser.localPackage = localPackage;
  const mount = () => { enterScreen(); return render(<App browser={browser} />, { exitOnCtrlC: false, patchConsole: false, incrementalRendering: true }); };
  let instance = mount();
  const stop = () => { stopped = true; abort.abort(); browser.dispose(); instance.unmount(); };
  const interrupt = () => { if (!handoff) stop(); };
  process.on("SIGINT", interrupt);
  process.on("exit", leaveScreen);
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.once(signal, stop);
  try {
    browser.start();
    while (!stopped) {
      await instance.waitUntilExit();
      instance.cleanup();
      leaveScreen();
      const pending = handoff;
      if (!pending || stopped) break;
      // Finish deferred stdin listener cleanup before stopping its reader.
      await new Promise<void>(resolve => setImmediate(resolve));
      process.stdin.setRawMode(false);
      process.stdin.pause();
      await leaveRawMode();
      try { abort.signal.throwIfAborted(); await pending.operation(abort.signal); pending.resolve(); }
      catch (error) { pending.reject(error); }
      finally {
        handoff = undefined;
        if (!stopped) instance = mount();
      }
    }
  } finally {
    browser.dispose(); instance.unmount(); instance.cleanup();
    await leaveRawMode();
    leaveScreen(); process.off("exit", leaveScreen);
    if (browser.environmentBusy) process.stderr.write("Finishing the environment operation before exit…\n");
    if (browser.starting) {
      process.stderr.write("Finishing the service start…\n");
      void browser.starting.then(line => { if (line) console.error(line); });
    }
    process.off("SIGINT", interrupt);
    for (const signal of ["SIGTERM", "SIGHUP"] as const) process.off(signal, stop);
  }
}
