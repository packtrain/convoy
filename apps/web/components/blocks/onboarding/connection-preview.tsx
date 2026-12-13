import { useEffect, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { deployment, installCommand, setupCommand } from "./commands";

const previewUrl = deployment || "<your Convex URL>";
const folderStepDuration = 2000;
const selected = "bg-[#34515f] text-[#ecf8ff]";
const muted = "text-[#939ba1]";
const accent = "text-[#9cc9db]";
const success = "text-[#9ccaa6]";

type DemoProps = { organization: string; project: string; prefix: string; tui: boolean };
type SceneProps = DemoProps & { time: number; folder: string };

function typing(value: string, elapsed: number) {
  const count = Math.floor(Math.max(0, elapsed) / 45);
  return (
    <>
      {value.slice(0, count)}
      {count < value.length && <span className={accent}>▍</span>}
    </>
  );
}

function Terminal({ time, project, prefix, folder, tui }: SceneProps) {
  const command = setupCommand(tui);
  return (
    <div className="p-5 [overflow-wrap:anywhere]">
      <div>
        <span className={success}>$ </span>
        {typing(`cd "${folder}"`, time + folderStepDuration)}
      </div>
      {time >= 0 && (
        <div>
          <span className={success}>$ </span>
          {typing(installCommand, time)}
        </div>
      )}
      {time >= 2000 && (
        <div>
          <span className={success}>$ </span>
          {/* A `--url` command still finishes typing before its output starts. */}
          {typing(command, (time - 2000) * Math.max(1, command.length / 20))}
        </div>
      )}
      {!tui && time >= 3000 && (
        <>
          <div className="my-4 font-bold">Convoy Setup</div>
          {!command.includes("--url") && (
            <div>
              ? Convex URL: <span className={accent}>{time >= 3700 ? previewUrl : "▍"}</span>
            </div>
          )}
          {time >= 4800 && <div className={muted}>Opening browser to authorize this device…</div>}
          {time >= 5000 && time < 6500 && <div>Waiting for approval…</div>}
          {time >= 6500 && (
            <div className={success}>
              ✔ Logged in as alex@example.com
              <br />✔ Credentials validated
            </div>
          )}
          {time >= 7200 && (
            <div className="truncate">
              ? Select a project:{" "}
              <span className={accent}>
                {project} ({prefix})
              </span>
            </div>
          )}
          {time >= 8200 && (
            <div>
              ? Profile name: <span className={accent}>{typing("Local Dev", time - 8400)}</span>
            </div>
          )}
          {time >= 9300 && (
            <div>
              ? Profile key (for config file):{" "}
              <span className={accent}>{typing("local-dev", time - 9500)}</span>
            </div>
          )}
          {time >= 10400 && (
            <div>
              ? Press Enter to use {folder}, or type another path: {time < 11500 && "▍"}
            </div>
          )}
          {time >= 11500 && (
            <div className="mt-4">
              <span className={success}>✓</span> Profile &quot;local-dev&quot; saved
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Environments({ time, organization, project, folder, prefix }: SceneProps) {
  const done = time >= 16000;
  const details = time >= 10200;
  const fields = details
    ? ([
        ["Profile name", "Local Dev", 10400],
        ["Profile key", "local-dev", 11300],
        ["Workspace path (target)", folder, 12100],
        ["Workspace mode", "Reuse existing directory ▾", 13600],
      ] as const)
    : ([
        ["Deployment HTTPS URL", previewUrl, 4500],
        ["Convoy API key (masked)", "••••••••••••", 6200],
      ] as const);
  const title = done
    ? "Add project · result"
    : time >= 14300
      ? "Review registration · Local"
      : details
        ? "Project details · Local"
        : time >= 8900
          ? "Link existing project · Local"
          : time >= 7600
            ? "Add project · Local"
            : "Connect to Convoy · Local";
  return (
    <>
      <div className="flex justify-between bg-[#1b1f22] px-3 pt-2">
        <span>
          <b className={accent}>convoy</b> &nbsp; Local / unix
        </span>
        <span className={muted}>client 0.231.0 · service 0.231.0</span>
      </div>
      <div className="grid flex-1 grid-cols-[28%_1fr]">
        <div className="min-w-0 bg-[#1b1f22] py-4">
          <div className={`px-3 ${muted}`}>
            ENVIRONMENTS
            <br />+ Add environment
          </div>
          <div className="mt-5 flex justify-between px-3">
            <b>▾ Local</b>
            <span>
              unix <span className={success}>●</span>
            </span>
          </div>
          <div className="pl-7">
            Actions
            <br />
            Credentials
          </div>
          <div className={`pl-7 ${done ? "" : selected}`}>+ Add project</div>
          {done && <div className={`mt-5 truncate pl-7 ${selected}`}>{project} (local-dev)</div>}
        </div>
        <div className="min-w-0 p-4">
          {time < 4200 ? (
            <b>Add project</b>
          ) : (
            <>
              <b>{title}</b>
              {done ? (
                <>
                  <p className="my-5">Registered. Service applied the project. Open Runs to observe work.</p>
                  <span className={selected}>[ Runs ]</span>
                </>
              ) : time >= 14300 ? (
                <>
                  <div className="my-5 truncate">
                    Link {project}<br />
                    Profile: Local Dev / local-dev<br />
                    Target workspace child: {folder}<br />
                    Workspace: Reuse existing directory
                  </div>
                  [ Back ] &nbsp; <span className={selected}>[ Register ]</span>
                </>
              ) : time >= 7600 && !details ? (
                <>
                  <div className={muted}>↑/↓ select · Enter choose · Esc back</div>
                  <div className={`mt-5 truncate ${selected}`}>
                    {time < 8900 ? "Link existing project" : `${organization} / ${project} (${prefix})`}
                  </div>
                  {time < 8900 && "Create new project"}
                </>
              ) : (
                <>
                  <div className={muted}>Type to edit · ↑/↓ or Tab moves between controls.</div>
                  {fields.map(([label, value, start], index) => {
                    const active =
                      time >= start && time < (fields[index + 1]?.[2] ?? (details ? 13900 : 7100));
                    return (
                      <div key={label} className="mt-3">
                        <div className={active ? accent : ""}>{label}</div>
                        <div className={`truncate ${active ? selected : "bg-[#1b1f22]"}`}>
                          [ {index === 3 ? value : time >= start && (!details && index === 0 ? value : typing(value, time - start))} ]
                        </div>
                      </div>
                    );
                  })}
                  {!details && (
                    <p className={`mt-3 ${muted}`}>Find both in Convoy under Profile settings → API keys.</p>
                  )}
                  <div className="mt-5">
                    [ Cancel ] &nbsp;{" "}
                    <span className={time >= (details ? 13900 : 7100) ? selected : accent}>
                      [ {details ? "Review registration" : "Load choices"} ]
                    </span>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function ConnectionPreview(props: DemoProps) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const duration = folderStepDuration + (props.tui ? 16000 : 11500);
  const [time, setTime] = useState(reduced ? duration : 0);
  const [paused, setPaused] = useState(false);
  const finished = time >= duration;
  useEffect(() => {
    if (paused || finished) return;
    const timer = window.setInterval(() => setTime((previous) => previous + 50), 50);
    return () => window.clearInterval(timer);
  }, [paused, finished]);

  const directory = props.project
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 22).replace(/^-|-$/g, "") || "project";
  const setupTime = time - folderStepDuration;
  return (
    <figure className="flex flex-1 flex-col">
      <div
        aria-hidden
        className="flex min-h-[370px] flex-1 flex-col overflow-hidden rounded-xl border bg-[#151719] text-xs leading-[1.65] text-[#d4d7d9] shadow-xl"
        style={{ fontFamily: "ui-monospace, Menlo, Consolas, monospace" }}
      >
        {props.tui && setupTime >= 3200 ? (
          <Environments {...props} time={setupTime} folder={`/home/alex/${directory}`} />
        ) : (
          <Terminal {...props} time={setupTime} folder={`/home/alex/${directory}`} />
        )}
      </div>
      <figcaption className="mt-4 flex items-center gap-3 text-xs text-muted-foreground">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="w-20"
          onClick={() => {
            if (finished) setTime(0);
            setPaused(!finished && !paused);
          }}
        >
          {finished ? (
            <>
              <RotateCcw /> Replay
            </>
          ) : paused ? (
            <>
              <Play /> Resume
            </>
          ) : (
            <>
              <Pause /> Pause
            </>
          )}
        </Button>
        <div className="relative flex h-7 flex-1 items-center rounded-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
          <div className="h-1 w-full overflow-hidden rounded-full bg-border">
            <div className="h-full bg-muted-foreground" style={{ width: `${(100 * time) / duration}%` }} />
          </div>
          <input
            type="range"
            aria-label="Walkthrough position"
            aria-valuetext={`${time / 1000} of ${duration / 1000} seconds`}
            max={duration}
            step={50}
            value={time}
            onChange={(event) => setTime(event.currentTarget.valueAsNumber)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </div>
        {props.tui ? "TUI" : "Terminal"} walkthrough
      </figcaption>
    </figure>
  );
}
