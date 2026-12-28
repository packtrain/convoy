"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { AudioLines } from "lucide-react";
import type { GenericSlide } from "yet-another-react-lightbox";

declare module "yet-another-react-lightbox" {
  interface SlideTypes {
    audio: SlideAudio;
  }
  interface SlideAudio extends GenericSlide {
    type: "audio";
    src: string;
  }
}

/**
 * Clicked controls swallow every key, so once a click took effect, focus goes back for the lightbox's arrows and Escape.
 * Not on focus itself: that would close the playback speed menu. Focus from Tab stays.
 */
function returnFocus({ currentTarget: audio }: SyntheticEvent<HTMLAudioElement>) {
  if (document.activeElement === audio && !audio.matches(":focus-visible")) audio.closest<HTMLElement>(".yarl__container")?.focus();
}

/** An audio file in the attachment lightbox: plays while in view, like the video slides (docs/specs/task-attachments.md). */
export function AudioSlide({ slide, offset }: { slide: { src: string }; offset: number }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (offset === 0) void audioRef.current?.play().catch(() => undefined);
    else audioRef.current?.pause();
  }, [offset]);

  return (
    // Always dark, like the lightbox around it.
    <div className="dark flex w-[min(90vw,32rem)] flex-col items-center gap-8 text-foreground" style={{ colorScheme: "dark" }}>
      <div className="flex size-28 items-center justify-center rounded-2xl bg-muted">
        <AudioLines className="size-12 text-muted-foreground" strokeWidth={1.5} />
      </div>
      {failed ? (
        <p className="text-sm text-muted-foreground">This browser can&apos;t play this file. Download it to listen.</p>
      ) : (
        <audio
          ref={audioRef}
          src={slide.src}
          controls
          controlsList="nodownload"
          preload="metadata"
          className="w-full"
          // Dragging the seek bar must not swipe to the next slide.
          onPointerDown={(event) => event.stopPropagation()}
          onPlay={returnFocus}
          onPause={returnFocus}
          onSeeked={returnFocus}
          onVolumeChange={returnFocus}
          onRateChange={returnFocus}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}
