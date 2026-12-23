import { useEffect, useReducer } from "react";

/** Rereads a countdown as it runs, until it reaches zero. */
export function useTicking(readMsLeft: () => number): number {
  const [, rerender] = useReducer((ticks: number) => ticks + 1, 0);
  const msLeft = readMsLeft();
  const over = msLeft === 0;
  useEffect(() => {
    if (over) return;
    // More often than each second, so that no second is skipped.
    const timer = setInterval(rerender, 250);
    return () => clearInterval(timer);
  }, [over]);
  return msLeft;
}
