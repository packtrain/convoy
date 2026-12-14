import { useEffect, useState, type RefObject } from "react";

/** The height of the editor toolbar inside `rootRef`, kept current; undefined until measured. A new `editor` brings a new toolbar. */
export function useToolbarHeight(rootRef: RefObject<HTMLElement | null>, enabled: boolean, editor?: unknown) {
  const [height, setHeight] = useState<number>();
  useEffect(() => {
    const toolbar = enabled ? rootRef.current?.querySelector('[role="toolbar"]') : null;
    if (!toolbar) return;
    const sync = () => setHeight(Math.round(toolbar.getBoundingClientRect().height));
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [rootRef, enabled, editor]);
  return height;
}
