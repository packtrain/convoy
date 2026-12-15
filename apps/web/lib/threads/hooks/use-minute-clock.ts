import { useCallback, useState, useSyncExternalStore } from "react";

const MINUTE = 60_000;

/**
 * The current time, read when ticking starts and again on each minute boundary while `ticking`
 * (OS-2974). A menu passes its open state, so opening it reads the real time.
 */
export function useMinuteClock(ticking: boolean): number {
  const [clock] = useState(() => ({ now: Date.now() }));
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!ticking) return () => {};
      let timer: ReturnType<typeof setTimeout>;
      const tick = () => {
        clock.now = Date.now();
        onChange();
        timer = setTimeout(tick, MINUTE - (Date.now() % MINUTE));
      };
      tick();
      return () => clearTimeout(timer);
    },
    [clock, ticking]
  );
  const read = useCallback(() => clock.now, [clock]);
  return useSyncExternalStore(subscribe, read, read);
}
