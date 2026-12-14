// Scheduled-upload time handling (user rule 2026-12-12): tapping
// 「交给小小v」 checks the FIT activity end instant; if it is still in
// the future the import is scheduled for 5 minutes AFTER that instant
// (buffer rule, same day — never import at the exact end second, so
// clock skew cannot make iGPSport see an activity ending in the
// future), expressed in Beijing time; if it has passed the import
// runs immediately. No visible per-record cron card is created: the
// space-internal minute poller is the only trigger.
//
// The end instant itself is UTC (FIT timestamps). Converting "local time
// to Beijing time" is expressing the same instant in Asia/Shanghai —
// e.g. an activity ending 21:03 in Paris (CET, UTC+1) ends 04:03 Beijing
// time the next day. The local wall clock is never read as Beijing time.
//
// Local timezone resolution (endpoint rule, 2026-12-12): the track
// ENDPOINT's GPS position (last GPS sample — a cross-timezone route is
// judged by where it finishes) is looked up via Open-Meteo
// `timezone=auto` (same no-key service as the weather rule,
// coordinates rounded to 2 decimals). That yields the IANA name, so
// DST on the activity date is handled by Intl. Without GPS (or if the
// lookup fails) the file's activity.local_timestamp UTC offset is
// used and labelled as such; the scheduled instant is unaffected
// either way, because it is derived from the UTC end instant directly.

export const UPLOAD_BUFFER_MS = 5 * 60 * 1000;

// Trigger instant for a future activity end: end + 5 minutes.
export function triggerEpochMs(endEpochMs: number): number {
  return endEpochMs + UPLOAD_BUFFER_MS;
}

import type { ActivityEndInfo } from "./fit";

export function fmtInTz(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(epochMs));
}

// Wall-clock string for a one-time cron job in Asia/Shanghai:
// "2026-12-15T04:03:00" (no offset suffix; the job carries the timezone).
export function beijingWallClock(epochMs: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date(epochMs));
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  // Some ICU builds render midnight as hour "24"; normalize.
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}:${get("second")}`;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const TZ_HOSTS = [
  "https://api.open-meteo.com/v1/forecast",
  "https://historical-forecast-api.open-meteo.com/v1/forecast",
];

// IANA timezone for a track position, or null when the lookup fails.
// Only the rounded coordinate leaves the space.
export async function resolveTimezone(
  lat: number,
  lon: number,
): Promise<string | null> {
  for (const host of TZ_HOSTS) {
    const url =
      `${host}?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
      `&hourly=temperature_2m&forecast_days=1&timezone=auto`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { "user-agent": "fit-jian-cha-yu-shang-chuan (Muse space)" },
      });
      if (!res.ok) continue;
      const body = (await res.json().catch(() => null)) as {
        timezone?: unknown;
      } | null;
      const tz = typeof body?.timezone === "string" ? body.timezone : null;
      if (tz && isValidTimeZone(tz)) return tz;
    } catch {
      // Try the next host; caller falls back to the file's UTC offset.
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export interface EndDisplay {
  timezone: string | null;
  // End instant "2026/12/14 21:03:00" in the endpoint's local
  // timezone, or null when neither a GPS timezone nor a file offset
  // is available.
  localText: string | null;
  // End instant in Beijing time: "2026/12/15 04:03:00".
  beijingText: string;
  // Trigger instant (end + 5 min buffer) in Beijing time.
  triggerBeijingText: string;
  // Trigger instant in the endpoint's local timezone, when known.
  triggerLocalText: string | null;
  // How the local rendering was derived, for display.
  source: string;
}

function offsetLabel(offsetSec: number): string {
  const h = offsetSec / 3600;
  const sign = h >= 0 ? "+" : "-";
  const abs = Math.abs(h);
  const whole = Math.floor(abs);
  const mins = Math.round((abs - whole) * 60);
  return mins === 0
    ? `UTC${sign}${whole}`
    : `UTC${sign}${whole}:${String(mins).padStart(2, "0")}`;
}

// Render the end instant locally (GPS timezone first, file offset as
// fallback) and in Beijing time. `knownTimezone` lets a caller reuse a
// timezone already resolved for this record instead of re-fetching.
export async function resolveEndDisplay(
  end: ActivityEndInfo,
  knownTimezone?: string | null,
): Promise<EndDisplay> {
  const beijingText = fmtInTz(end.endEpochMs, "Asia/Shanghai");
  const triggerMs = triggerEpochMs(end.endEpochMs);
  const triggerBeijingText = fmtInTz(triggerMs, "Asia/Shanghai");
  let timezone = knownTimezone ?? null;
  if (!timezone && end.lat !== null && end.lon !== null) {
    timezone = await resolveTimezone(end.lat, end.lon);
  }
  if (timezone) {
    return {
      timezone,
      localText: fmtInTz(end.endEpochMs, timezone),
      beijingText,
      triggerBeijingText,
      triggerLocalText: fmtInTz(triggerMs, timezone),
      source: `按轨迹终点 GPS 坐标查时区（Open-Meteo timezone=auto，跨时区以终点为准）`,
    };
  }
  if (end.localOffsetSec !== null) {
    return {
      timezone: null,
      localText: fmtInTz(end.endEpochMs + end.localOffsetSec * 1000, "UTC"),
      beijingText,
      triggerBeijingText,
      triggerLocalText: fmtInTz(
        triggerMs + end.localOffsetSec * 1000,
        "UTC",
      ),
      source:
        end.lat === null
          ? `无 GPS 轨迹，无法按终点判定，按文件时区偏移（activity.local_timestamp，${offsetLabel(end.localOffsetSec)}）推算当地时间`
          : `终点时区查询未成功，按文件时区偏移（activity.local_timestamp，${offsetLabel(end.localOffsetSec)}）推算当地时间`,
    };
  }
  return {
    timezone: null,
    localText: null,
    beijingText,
    triggerBeijingText,
    triggerLocalText: null,
    source:
      "无 GPS 轨迹且文件无 local_timestamp，无法按终点判定当地时区，只按北京时间排期",
  };
}
