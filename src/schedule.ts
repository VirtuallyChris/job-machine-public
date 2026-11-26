/** The daily scan's timing, in the container's local time zone (TZ in compose). */

export const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** When the next daily scan is due (unix ms), or null if paused. */
export function nextDailyAt(hour: number, enabled: boolean, lastDate: string | null, now = new Date()): number | null {
  if (!enabled) return null;
  const today = new Date(now);
  today.setHours(hour, 0, 0, 0);
  // Not run yet today: due at the hour, or now if the hour has passed (the NAS was off).
  if (lastDate !== localDate(now)) return Math.max(today.getTime(), now.getTime());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return tomorrow.getTime();
}

export const QUICK_DEFAULTS = { every_minutes: 60, from_hour: 5, to_hour: 23 } as const;

/**
 * Whether a quick scan (watchlist boards only) is due: N minutes since the last
 * scan of any kind, inside the waking hours, and scans not paused.
 */
export function quickScanDue(
  q: { every_minutes?: number; from_hour?: number; to_hour?: number } | undefined,
  enabled: boolean,
  lastScanAt: number | null,
  now = new Date(),
): boolean {
  const c = { ...QUICK_DEFAULTS, ...q };
  if (!enabled || c.every_minutes <= 0) return false;
  const h = now.getHours();
  if (h < c.from_hour || h >= c.to_hour) return false;
  return lastScanAt === null || now.getTime() - lastScanAt >= c.every_minutes * 60_000;
}
