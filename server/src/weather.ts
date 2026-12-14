// Weather backfill: when a corrected FIT file has no weather_conditions
// messages, fetch the local weather for the track's GPS positions and
// activity times from Open-Meteo (no API key) and write standard
// weather_conditions messages into the corrected file.
//
// Endpoint choice by activity date:
// - Historical (ended more than 7 days ago): archive API (ERA5 actuals)
//   first, then historical-forecast, then forecast (past_days window).
// - Recent / future: forecast API first, then historical-forecast API
//   (same Open-Meteo forecast data; also the fallback when the main
//   forecast host is rate-limited, as observed 2026-12-11: shared egress
//   IP had exhausted the 10,000/day free quota), then archive for the
//   past part.
// Only sampling-point coordinates leave the space, rounded to 2 decimals
// (~1 km, well inside the weather grid). Values the API does not return
// stay missing in the file (invalid field values) — never invented; the
// archive API has no precipitation_probability, so that field is omitted
// for archive-sourced entries and the report says so.
//
// Failure (no GPS track, API down/rate-limited, date out of range) is
// reported as 天气未添加 with the reason and never blocks the upload
// queue by itself. A written file that fails re-validation (GPS hard
// gate or Garmin SDK decode getting worse) is discarded and the
// pre-weather bytes are kept.

import {
analyzeFit,
compareGpsIntegrity,
existingWeatherInfo,
getActivityEndInfo,
insertWeatherConditions,
notAddedWeatherInfo,
summarizeWeatherEntries,
weatherConditionLabel,
weatherSamplePoints,
withGpsIntegrityCheck,
withWeatherCheck,
wmoToFitCondition,
type FitReport,
type WeatherEntryInfo,
type WeatherEntryInput,
type WeatherInfo,
type WeatherSamplePoint,
} from "./fit";
import { analyzeWithSdk, runSdkCheck } from "./sdk";
import { resolveEndDisplay } from "./schedule";

const FIT_EPOCH_OFFSET = 631065600; // 1989-12-31T00:00:00Z

interface Endpoint {
  id: "archive" | "forecast" | "historical-forecast";
  url: string;
  label: string;
  hasPrecipProb: boolean;
}

const ENDPOINTS: Record<Endpoint["id"], Endpoint> = {
  archive: {
    id: "archive",
    url: "https://archive-api.open-meteo.com/v1/archive",
    label: "Open-Meteo 历史实况（ERA5 archive API）",
    hasPrecipProb: false,
  },
  forecast: {
    id: "forecast",
    url: "https://api.open-meteo.com/v1/forecast",
    label: "Open-Meteo 预报（forecast API）",
    hasPrecipProb: true,
  },
  "historical-forecast": {
    id: "historical-forecast",
    url: "https://historical-forecast-api.open-meteo.com/v1/forecast",
    label: "Open-Meteo 预报（historical-forecast API）",
    hasPrecipProb: true,
  },
};

interface HourlySeries {
  // epoch ms of the hour -> values
  byHour: Map<number, Record<string, number | null>>;
}

async function fetchHourly(
  endpoint: Endpoint,
  lat: number,
  lon: number,
  startDate: string,
  endDate: string,
): Promise<HourlySeries> {
  const vars = [
    "temperature_2m",
    "apparent_temperature",
    "relative_humidity_2m",
    "weather_code",
    "wind_speed_10m",
    "wind_direction_10m",
    endpoint.hasPrecipProb ? "precipitation_probability" : "precipitation",
  ].join(",");
  const url =
    `${endpoint.url}?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
    `&hourly=${vars}&wind_speed_unit=ms&timezone=UTC` +
    `&start_date=${startDate}&end_date=${endDate}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  let res: Response;
  try {
    res = await fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": "fit-jian-cha-yu-shang-chuan (Muse space)" },
    });
  } catch (e) {
    throw new Error(
      `${endpoint.id} 接口请求失败（${e instanceof Error ? e.message : String(e)}）`,
    );
  } finally {
    clearTimeout(timer);
  }
  const body = (await res.json().catch(() => null)) as {
    error?: boolean;
    reason?: string;
    hourly?: Record<string, (number | string | null)[]>;
  } | null;
  if (!res.ok || !body || body.error || !body.hourly) {
    const reason = body?.reason ?? `HTTP ${res.status}`;
    throw new Error(
      `${endpoint.id} 接口返回 ${res.status}（${reason}）`,
    );
  }
  const times = body.hourly.time ?? [];
  const byHour = new Map<number, Record<string, number | null>>();
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (typeof t !== "string") continue;
    const epochMs = Date.parse(`${t}:00Z`.replace("T", "T"));
    if (!Number.isFinite(epochMs)) continue;
    const row: Record<string, number | null> = {};
    for (const key of Object.keys(body.hourly)) {
      if (key === "time") continue;
      const v = body.hourly[key]?.[i];
      row[key] = typeof v === "number" && Number.isFinite(v) ? v : null;
    }
    byHour.set(epochMs, row);
  }
  return { byHour };
}

function isoDateUtc(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

interface FetchedWeather {
  inputs: WeatherEntryInput[];
  entries: WeatherEntryInfo[];
  sources: string[];
  errors: string[];
}

async function fetchWeatherForSamples(
  samples: WeatherSamplePoint[],
): Promise<FetchedWeather> {
  const nowMs = Date.now();
  const sampleMs = samples.map((s) => (s.fitTs + FIT_EPOCH_OFFSET) * 1000);
  const firstMs = Math.min(...sampleMs);
  const lastMs = Math.max(...sampleMs);
  const historical = lastMs < nowMs - 7 * 24 * 3600 * 1000;
  const order: Endpoint[] = historical
    ? [ENDPOINTS.archive, ENDPOINTS["historical-forecast"], ENDPOINTS.forecast]
    : [ENDPOINTS.forecast, ENDPOINTS["historical-forecast"], ENDPOINTS.archive];
  const startDate = isoDateUtc(firstMs - 3600 * 1000);
  const endDate = isoDateUtc(lastMs + 3600 * 1000);

  // Group samples by rounded coordinate: one hourly series per grid cell.
  const groups = new Map<string, { lat: number; lon: number; idx: number[] }>();
  samples.forEach((s, i) => {
    const lat = Math.round(s.lat * 100) / 100;
    const lon = Math.round(s.lon * 100) / 100;
    const key = `${lat},${lon}`;
    const g = groups.get(key) ?? { lat, lon, idx: [] };
    g.idx.push(i);
    groups.set(key, g);
  });

  const inputs: (WeatherEntryInput | null)[] = samples.map(() => null);
  const entries: (WeatherEntryInfo | null)[] = samples.map(() => null);
  const sources = new Set<string>();
  const errors: string[] = [];

  for (const group of groups.values()) {
    let series: HourlySeries | null = null;
    let usedEndpoint: Endpoint | null = null;
    for (const endpoint of order) {
      try {
        const candidate = await fetchHourly(
          endpoint,
          group.lat,
          group.lon,
          startDate,
          endDate,
        );
        // Accept only if at least one needed hour has a temperature;
        // an all-null series (date out of range) falls through to the
        // next endpoint instead of masquerading as data.
        const hasData = group.idx.some((i) => {
          const hourMs = Math.round((sampleMs[i] ?? 0) / 3600000) * 3600000;
          return candidate.byHour.get(hourMs)?.temperature_2m != null;
        });
        if (!hasData) {
          errors.push(`${endpoint.id} 接口对该日期无数据（超出可查范围或尚未生成）`);
          continue;
        }
        series = candidate;
        usedEndpoint = endpoint;
        break;
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    if (!series || !usedEndpoint) continue;
    sources.add(usedEndpoint.label);
    for (const i of group.idx) {
      const sample = samples[i];
      const ms = sampleMs[i];
      if (!sample || ms === undefined) continue;
      const hourMs = Math.round(ms / 3600000) * 3600000;
      const row = series.byHour.get(hourMs);
      if (!row || row.temperature_2m == null) continue;
      const conditionCode = wmoToFitCondition(row.weather_code ?? null);
      const windSpeedMs = row.wind_speed_10m ?? null;
      inputs[i] = {
        fitTs: sample.fitTs,
        reportType: ms > nowMs ? 1 : 0,
        temperatureC: row.temperature_2m,
        feelsLikeC: row.apparent_temperature ?? null,
        conditionCode,
        windDirectionDeg: row.wind_direction_10m ?? null,
        windSpeedMs,
        precipProbPct: usedEndpoint.hasPrecipProb
          ? (row.precipitation_probability ?? null)
          : null,
        humidityPct: row.relative_humidity_2m ?? null,
      };
      entries[i] = {
        timeUtc: new Date(ms).toISOString(),
        temperatureC: Math.round(row.temperature_2m),
        feelsLikeC:
          row.apparent_temperature == null
            ? null
            : Math.round(row.apparent_temperature),
        conditionLabel: weatherConditionLabel(conditionCode),
        windSpeedKmh:
          windSpeedMs === null ? null : Math.round(windSpeedMs * 3.6 * 10) / 10,
        windDirectionDeg:
          row.wind_direction_10m == null
            ? null
            : Math.round(row.wind_direction_10m),
        humidityPct:
          row.relative_humidity_2m == null
            ? null
            : Math.round(row.relative_humidity_2m),
        precipProbPct: usedEndpoint.hasPrecipProb
          ? row.precipitation_probability == null
            ? null
            : Math.round(row.precipitation_probability)
          : null,
        precipitationMm: usedEndpoint.hasPrecipProb
          ? null
          : (row.precipitation ?? null),
      };
    }
  }

  return {
    inputs: inputs.filter((v): v is WeatherEntryInput => v !== null),
    entries: entries.filter((v): v is WeatherEntryInfo => v !== null),
    sources: [...sources],
    errors,
  };
}

export interface EnsureWeatherResult {
  bytes: Uint8Array;
  weather: WeatherInfo;
  changed: boolean;
}

export function weatherVerified(before: Pick<ReturnType<typeof runSdkCheck>,"decodeErrorCount">,
  after: Pick<ReturnType<typeof runSdkCheck>,"status"|"decodeErrorCount">) {
  return after.status !== "unavailable" && after.status !== "fail" &&
    after.decodeErrorCount <= before.decodeErrorCount;
}

// Add weather to the corrected bytes when missing. Existing weather is
// returned untouched. The written file must keep the GPS hard gate green
// against the original upload and must not make the Garmin SDK decode
// worse; otherwise the insertion is discarded.
export async function ensureWeather(
  correctedBytes: Uint8Array,
  originalBytes: Uint8Array,
): Promise<EnsureWeatherResult> {
  const existing = existingWeatherInfo(correctedBytes);
  if (existing) {
    return { bytes: correctedBytes, weather: existing, changed: false };
  }
  const samples = weatherSamplePoints(correctedBytes);
  if (!samples || samples.length === 0) {
    return {
      bytes: correctedBytes,
      weather: notAddedWeatherInfo(
        "这条记录没有有效 GPS 轨迹，无法按位置取当地天气",
        0,
      ),
      changed: false,
    };
  }
  let fetched: FetchedWeather;
  try {
    fetched = await fetchWeatherForSamples(samples);
  } catch (e) {
    return {
      bytes: correctedBytes,
      weather: notAddedWeatherInfo(
        `天气接口取数失败（${e instanceof Error ? e.message : String(e)}）`,
        samples.length,
      ),
      changed: false,
    };
  }
  if (fetched.inputs.length === 0) {
    const detail = [...new Set(fetched.errors)].slice(0, 3).join("；");
    return {
      bytes: correctedBytes,
      weather: notAddedWeatherInfo(
        `Open-Meteo 未返回该时间/地点的天气${detail ? `（${detail}）` : ""}`,
        samples.length,
      ),
      changed: false,
    };
  }
  let inserted: Uint8Array;
  try {
    inserted = insertWeatherConditions(correctedBytes, fetched.inputs).bytes;
  } catch (e) {
    return {
      bytes: correctedBytes,
      weather: notAddedWeatherInfo(
        e instanceof Error ? e.message : String(e),
        samples.length,
      ),
      changed: false,
    };
  }
  const gps = compareGpsIntegrity(originalBytes, inserted);
  if (gps.status !== "pass") {
    return {
      bytes: correctedBytes,
      weather: notAddedWeatherInfo(
        `写入天气后 GPS 逐点比对未通过，已放弃添加、保留原修正版（${gps.evidence}）`,
        samples.length,
      ),
      changed: false,
    };
  }
  // An unavailable decoder cannot verify newly inserted weather.
  const reportForSdk = analyzeFit(inserted).report;
  const sdkBefore = runSdkCheck(correctedBytes, reportForSdk, false);
  const sdkAfter = runSdkCheck(inserted, reportForSdk, false);
  if (!weatherVerified(sdkBefore,sdkAfter)) {
    return {
      bytes: correctedBytes,
      weather: notAddedWeatherInfo(
        `写入天气后官方 SDK 解码校验未通过（${sdkAfter.status === "unavailable" ? "SDK 不可用" : sdkAfter.mismatches[0] ?? `解码错误 ${sdkAfter.decodeErrorCount} 个`}），已放弃添加、保留原修正版`,
        samples.length,
      ),
      changed: false,
    };
  }
  const weather: WeatherInfo = {
    status: "added",
    count: fetched.entries.length,
    sampledCount: samples.length,
    ...summarizeWeatherEntries(fetched.entries),
    source: fetched.sources.join(" + "),
    isForecast: fetched.inputs.some((i) => i.reportType === 1),
    reason: null,
    entries: fetched.entries,
  };
  return { bytes: inserted, weather, changed: true };
}

// Full finalize for a check path (upload / recheck / repair / backfill):
// ensure weather, re-analyze if the file changed, then merge weather,
// SDK, and GPS checks into the report in that order.
export async function finalizeWithWeather(
  report: FitReport,
  correctedBytes: Uint8Array,
  originalBytes: Uint8Array,
): Promise<{ report: FitReport; bytes: Uint8Array; weather: WeatherInfo }> {
  const ensured = await ensureWeather(correctedBytes, originalBytes);
  let merged = ensured.changed ? analyzeFit(ensured.bytes).report : report;
  merged = withWeatherCheck(merged, ensured.weather);
  merged = analyzeWithSdk(merged, ensured.bytes, ensured.bytes);
  merged = withGpsIntegrityCheck(merged, originalBytes, ensured.bytes);
  // Resolve the track's local timezone for the activity end instant so
  // list/detail can show local + Beijing end times before the user taps
  // 上传 (the scheduled-upload rule). Best-effort: on lookup failure the
  // summary keeps the activity.local_timestamp offset rendering.
  const endInfo = getActivityEndInfo(ensured.bytes);
  if (endInfo && endInfo.lat !== null && endInfo.lon !== null) {
    const display = await resolveEndDisplay(endInfo);
    if (display.timezone) {
      merged = {
        ...merged,
        summary: {
          ...merged.summary,
          endTimeLocal: display.localText,
          endTimezone: display.timezone,
          endTimezoneSource: display.source,
        },
      };
    }
  }
  return { report: merged, bytes: ensured.bytes, weather: ensured.weather };
}
