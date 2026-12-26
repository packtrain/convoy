"use client";

import { useRef, useState, type ReactElement } from "react";
import { useReducedMotion } from "motion/react";
import { useTheme } from "next-themes";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { Walkthrough } from "@/lib/getting-started/actions";
import { cn } from "@/lib/utils";

// Each step pairs its caption start with a still frame for manual navigation, in seconds.
const lessons = {
  sections: [
    [0, 1.6, "Click Add task at the bottom of the list."],
    [2.1, 3.7, "Type # and press Space."],
    [4.1, 5.8, "Type the section name, then press Enter."],
    [6.5, 7.8, "Use Add task under Launch to put a task in the new section."],
    [8.6, 10.3, "Click the gear in the top right to open View settings."],
    [10.9, 12.6, "Under Group by, choose Status. You can also group by assignee, priority or label."],
    [14.6, 15.8, "Your tasks are grouped by status. Choose Section to switch back."],
  ],
  board: [
    [0, 1.6, "Click the grid icon next to List to open Board view."],
    [2.5, 3.6, "The columns show tasks by status."],
    [4.5, 5.8, "Click the gear in the top right to open View settings."],
    [6.3, 7.8, "Under Columns by, choose Priority."],
    [9.6, 10.5, "The columns now show Critical, High and Medium priority tasks."],
    [11.2, 14.4, "Open View settings again. Under Rows by, choose Status."],
    [15.3, 16.4, "Read across a row to compare priorities within one status."],
    [17.8, 20, "To swap rows and columns, open View settings and choose Status under Columns by."],
    [21.3, 22.4, "Status now runs across the top and priority down the side."],
    [23.5, 24.5, "Click the list icon to switch back."],
    [25.2, 26.3, "You're back in List view."],
  ],
  repeat: [
    [0, 1.6, "Click a task row to open its details. Subtasks can't repeat."],
    [2.4, 3.1, "Find Repeat below Due date in the task sidebar."],
    [4.4, 5, "Click Does not repeat to open the schedule."],
    [6.1, 8.4, "Choose how often to repeat. Here we add Thursday to a Monday schedule."],
    [9.2, 10.8, "Check the time zone and where Convoy will create each task."],
    [11, 12, "Turn on Start a thread for every occurrence to run an agent each time."],
    [13.3, 16.1, "Select a working directory on a connected CLI profile."],
    [17.1, 20.3, "Open the agent picker. Under Codex, select GPT-6.3 Astra."],
    [21.6, 24.3, "Write the prompt you want the agent to follow each time."],
    [25, 26.8, "Click Make recurring to save the schedule and thread settings."],
  ],
} as const;

export function OrganizeWalkthrough({ topic, title, children }: { topic: Walkthrough; title: string; children: ReactElement }) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog>
      <DialogTrigger ref={trigger} asChild>
        {children}
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
        closeButtonClassName="static col-start-1 row-start-1 mr-2 self-center justify-self-end"
        className="max-h-[95dvh] max-w-[calc(100%-1rem)] gap-0 overflow-y-auto p-0 shadow-2xl sm:max-w-[min(880px,140dvh)]"
      >
        <DialogTitle className="col-start-1 row-start-1 py-3 pr-12 pl-5">{title}</DialogTitle>
        <Player topic={topic} title={title} />
      </DialogContent>
    </Dialog>
  );
}

function Player({ topic, title }: { topic: Walkthrough; title: string }) {
  const { resolvedTheme } = useTheme();
  const reduced = useReducedMotion();
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(!reduced);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  const steps = lessons[topic];
  const step = steps.findLastIndex(([start]) => time >= start);
  const last = step === steps.length - 1;
  const replay = !playing && duration > 0 && time >= duration;
  const Toggle = playing ? Pause : replay ? RotateCcw : Play;
  const src = `/walkthroughs/${topic}-${resolvedTheme === "dark" ? "dark" : "light"}.mp4`;

  function seek(index: number) {
    const video = ref.current;
    if (!video) return;
    video.pause();
    setPlaying(false);
    const frame = steps[index][1];
    if (!failed) video.currentTime = frame;
    setTime(frame);
  }

  function toggle() {
    const video = ref.current;
    if (!video || playing) return video?.pause();
    if (replay) {
      video.currentTime = 0;
      setTime(0);
    }
    void video.play().catch(() => setPlaying(false));
  }

  return (
    <>
      <video
        key={src}
        ref={ref}
        aria-label={title}
        className={cn("aspect-video w-full border-y", failed && "hidden")}
        src={src}
        autoPlay={playing}
        muted
        playsInline
        onLoadedMetadata={(event) => {
          setFailed(false);
          setDuration(event.currentTarget.duration);
          event.currentTarget.currentTime = time;
        }}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />
      <div className="px-4 pt-3 pb-4 sm:px-5">
        <DialogDescription aria-live="polite" className="min-h-10 text-foreground sm:min-h-6">
          {steps[step][2]}
        </DialogDescription>
        {failed && <p className="mt-2 text-xs text-muted-foreground">Video unavailable. Use the arrows to read each step.</p>}
        <div className="mt-2 flex items-center gap-3">
          {!failed && (
            <Button size="icon" className="rounded-full" aria-label={playing ? "Pause" : replay ? "Replay" : "Play"} onClick={toggle}>
              <Toggle className={cn(!replay && "fill-current")} />
            </Button>
          )}
          <div className="flex flex-1 gap-1">
            {steps.map(([start, , caption], i) => {
              const end = steps[i + 1]?.[0] ?? duration;
              const progress = i < step ? 1 : i > step || end <= start ? 0 : (time - start) / (end - start);
              return (
                <button
                  key={start}
                  type="button"
                  className="group flex h-8 flex-1 cursor-pointer items-center"
                  aria-label={`Step ${i + 1}. ${caption}`}
                  aria-current={step === i ? "step" : undefined}
                  onClick={() => seek(i)}
                >
                  <span className="h-1 w-full overflow-hidden rounded-full bg-foreground/15 group-hover:bg-foreground/30">
                    <span className="block size-full origin-left bg-foreground" style={{ transform: `scaleX(${progress})` }} />
                  </span>
                </button>
              );
            })}
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {step + 1} / {steps.length}
          </span>
          <div className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label="Previous step" disabled={step === 0} onClick={() => seek(step - 1)}>
              <ChevronLeft />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Next step" disabled={last} onClick={() => seek(step + 1)}>
              <ChevronRight />
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
