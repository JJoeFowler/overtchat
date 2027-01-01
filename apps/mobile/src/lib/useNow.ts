import { useEffect, useState } from "react";
import { everyOnScreen } from "@/lib/onScreen";

/**
 * The current time, refreshed on an interval, for row ages and running times. It
 * stands still while the app is out of sight, and is right again on return.
 */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyOnScreen(() => setNow(Date.now()), intervalMs), [intervalMs]);
  return now;
}
