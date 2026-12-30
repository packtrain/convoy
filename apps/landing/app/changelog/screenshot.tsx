"use client";

import Image from "next/image";
import { useRef } from "react";
import { X } from "lucide-react";

// An entry's screenshot. Click opens it full size in a native <dialog> (docs/specs/landing-changelog.md).
export function Screenshot({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()} className={`mx-auto mt-8 block cursor-zoom-in ${width < 800 ? "" : "w-full"}`}>
        {/* 2x PNG or GIF, served as is: re-encoding blurs UI text. A tight crop keeps its own width, unstretched. */}
        <Image src={src} alt={alt} width={width} height={height} unoptimized className={`h-auto border border-white/10 ${width < 800 ? "max-w-full" : "w-full"}`} />
      </button>
      <dialog
        ref={dialog}
        aria-label={alt}
        onClick={() => dialog.current?.close()}
        className="m-auto max-h-none max-w-none cursor-zoom-out bg-transparent p-0 backdrop:bg-black/90"
      >
        <Image src={src} alt={alt} width={width} height={height} unoptimized className="h-auto max-h-[94vh] w-auto max-w-[94vw] border border-white/10" />
        <button type="button" aria-label="Close" className="fixed right-4 top-4 rounded-full bg-black/60 p-2 text-white/80 hover:text-white">
          <X className="size-5" />
        </button>
      </dialog>
    </>
  );
}
