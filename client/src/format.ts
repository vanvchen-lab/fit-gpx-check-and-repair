import { useEffect, useState } from "react";

// Live clock for scheduled-upload countdowns. Ticks every 20 s, which
// keeps the minute display honest without re-rendering constantly.
export function useNow(intervalMs = 20000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

// "还有 2 天 3 小时 14 分" / "还有 5 小时 2 分" / "还有 38 分" /
// "还有不到 1 分钟" / "已到点".
export function formatCountdown(targetMs: number, nowMs: number): string {
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return "已到点";
  const totalMin = Math.floor(diffMs / 60000);
  if (totalMin < 1) return "还有不到 1 分钟";
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `还有 ${days} 天 ${hours} 小时 ${mins} 分`;
  if (hours > 0) return `还有 ${hours} 小时 ${mins} 分`;
  return `还有 ${mins} 分`;
}

// Activity end instant still in the future? summary.endTimeUtc is
// "2026/12/17 09:46:46 UTC". Weather attached to a future activity
// can only be a forecast, and the UI says so plainly.
export function isFutureActivityEnd(endTimeUtc: string | null): boolean {
  if (!endTimeUtc) return false;
  const ms = Date.parse(
    `${endTimeUtc.slice(0, 10).replaceAll("/", "-")}T${endTimeUtc.slice(11, 19)}Z`,
  );
  return Number.isFinite(ms) && ms > Date.now();
}
