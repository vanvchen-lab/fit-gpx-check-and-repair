// Actions for FIT 检查与上传.
//
// Flow: user uploads a .fit file -> server preserves device/source fields, runs plausibility checks, and
// stores original + corrected copies. Records held by the graded slope
// gate, or whose verdict fails, wait in pending_confirm; the user can
// repair fixable problems in the space (repairRecord, undoable, with a
// before/after data view via getRepairDetail), then tap 「交给小小v」
// (startUpload): that confirms any slope-gate hold and directly dispatches
// an agent task (ctx.agent.spawnTask) to import the latest corrected file
// into iGPSport in the cloud browser and write the result back with
// reportUploadResult. If dispatch fails the record falls back to the
// pending_upload queue. No iGPSport credentials ever touch this space.
//
// Weather rule: a corrected file with no weather_conditions messages gets
// Open-Meteo weather for its GPS track positions + activity times written
// in as standard weather_conditions (see weather.ts); existing weather is
// never overwritten, and a failed fetch is reported, never faked, and
// never blocks the upload queue by itself.
//
// GPS hard rule: correction/repair never modifies position_lat/long or
// altitude. Every write path re-compares the protected map fields against
// the original file (withGpsIntegrityCheck); any mismatch fails the
// verdict, holds the record in pending_confirm, and blocks confirmUpload /
// startUpload / listPendingUpload outright.
//
// Handover + scheduled-upload rules (2026-12-12, replaces the same-day
// full-auto rule): uploading a FIT only auto-checks and auto-corrects it
// (original device identity, weather backfill, GPS/SDK gates, map). A record
// whose checks all pass then stops in pending_upload （待交付） and a
// warn/fail record stops in pending_confirm — nothing is scheduled or
// imported until the user taps 「交给小小v」 (startUpload; confirmUpload
// is the same handover for a warn/fail record), which stamps
// handedOverAt and runs the end-time branch. A repair/undo/recheck that
// turns pass likewise returns to 待交付 and waits for the tap (a record
// already handed over and scheduled keeps its schedule). Stock records
// are never retroactively scheduled/uploaded.
// The branch first reads the FIT
// activity end instant from the stored corrected file. If it has passed,
// the import dispatches immediately as above. If it is still in the
// future, the record enters 已定时 (scheduled) at that instant expressed
// in Beijing time (Asia/Shanghai); the local timezone comes from the GPS
// track position (Open-Meteo timezone=auto), falling back to the
// activity.local_timestamp offset without GPS. No per-record cron is
// created: a space-dispatched agent cannot create cron jobs at all
// (cron.add needs a durable presentation chat owner and the dispatched
// agent has no cron.add_artifact_action tool — both verified 2026-12-12).
// Instead a builder-installed silent space-action poller
// (fit-scheduled-upload-poller, every minute) calls
// fireDueScheduledUploads, which re-reads each due 已定时 record and only
// claims + dispatches the iGPSport import agent when it is still
// scheduled, handed over, due, and GPS-identical — a record cancelled/
// held/deleted/uploaded in the meantime is never imported. If the poller
// ever goes missing, a due scheduled record shows an overdue tap in the
// UI that runs the immediate branch. 「交给小小v」 is also the
// warn-confirm and failure-retry entry.
//
// Refinements (2026-12-12, same day, user-decided): (1) buffer — the
// scheduled trigger is end + 5 minutes, never the exact end second
// (stock scheduled records were shifted +5 min by migration 0009);
// (2) weather is NOT refreshed at fire time; (3) the space-internal
// minute poller is the only schedule trigger — no visible per-record
// cron card is ever created; (4) an auto-handover switch (default
// off): on = check-pass records run the branch automatically, warn/
// fail always stop for review, stock records are never retroactively
// triggered by flipping it; (5) a failed import retries automatically
// once, then stops in upload_failed and notices are dispatched on
// WeChat (existing bridge) + the 骑行空间 side chat; (6) local timezone is judged by the
// track ENDPOINT (no GPS -> file UTC offset, labelled); (7) dedupe
// requires date + start time ±1 min + distance ±0.05 km + duration
// ±5 s, all four.
//
// Improvements (2026-12-12, user-decided 1-6; power-zone analysis
// explicitly not wanted): (1) success notices on BOTH WeChat and the
// 骑行空间 side chat (activity/distance/detail link; originally the
// main chat, moved to the side chat later the same day at the user's
// word — main chat gets no notice, and final-failure notices use the
// same two channels), plus a test-notification action verifying both
// channels. (2)
// scheduled records show a live countdown in the UI. (3)
// high-confidence auto-repair switch (default ON): high items apply
// on upload and are logged with avg-speed evidence; speed repairs
// preserve total distance/timer/average speed by compensating in a
// subsequent segment, infeasible compensation downgrades to manual
// confirm; medium waits for the checkbox, low annotate-only. (4)
// batch handover (2026-12-14: explicit IDs only, never all rows). (5) record search/filter by
// date/distance/status (client). (6) data-quality trend (client).
// Stock scheduled records are untouched: new logic applies to new
// uploads / explicit taps only.
//
// Countdown rule (2026-12-12, user report on record id=8 玛德琳): after
// a repair the UI showed a countdown before the user had tapped
// 「交给小小v」, and the handover button only reappeared after leaving
// and re-entering the space. A countdown may exist ONLY when the
// record is truly scheduled AND handedOverAt is stamped. So: repair /
// undo / recheck on a record that was not already handed-over-and-
// scheduled clears every stale schedule field and handedOverAt (warn/
// fail always stops in pending_confirm, auto-handover switch or not —
// the switch only ever auto-hands a record whose every check passes),
// beginScheduledUpload refuses a scheduled row without a handover
// stamp, and the client gates the countdown on scheduled +
// handedOverAt + scheduledUploadAt and applies the mutation's returned
// record to its cache immediately instead of waiting for a refetch.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { listRecord } from "./listView";
import { sql, and, desc, eq, isNull, ne, like } from "drizzle-orm";
import * as schema from "./schema";
import {
analyzeFit,
applyRepairs,
buildRepairDetail,
buildTrackDetail,
compareGpsIntegrity,
existingWeatherInfo,
getActivityEndInfo,
getMeterRows,
notAddedWeatherInfo,
REPAIR_PLAN_VERSION,
selectHighConfidenceAutoRepairIds,
withGpsIntegrityCheck,
withWeatherCheck,
type FitReport,
type FitSummary,
} from "./fit";
import { analyzeWithSdk, runSdkCheck, withSdkCheck } from "./sdk";
import { finalizeWithWeather } from "./weather";
import { fmtInTz, resolveEndDisplay, triggerEpochMs } from "./schedule";
import {
buildDedupeInstruction,
handleUploadFailure,
uploadSuccessPlan,
} from "./uploadRules";
import {
batchEligibility,
executeBatchHandover,
type DeliveryRecordLike,
} from "./deliveryRules";

const checkStatusSchema = z.enum(["pass", "warn", "fail"]);
const queueStatusSchema = z.enum([
  "pending_confirm",
  "pending_upload",
  "scheduled",
  "uploading",
  "uploaded",
  "upload_failed",
  "cancelled",
]);

const summarySchema = z.object({
  startTimeUtc: z.string().nullable(),
  startTimeBeijing: z.string().nullable(),
  localOffsetNote: z.string().nullable(),
  endTimeUtc: z.string().nullable(),
  endTimeBeijing: z.string().nullable(),
  endTimeLocal: z.string().nullable(),
  endTimezone: z.string().nullable(),
  endTimezoneSource: z.string().nullable(),
  endTimeSource: z.string().nullable(),
  distanceKm: z.number().nullable(),
  timerSec: z.number().nullable(),
  elapsedSec: z.number().nullable(),
  avgSpeedKmh: z.number().nullable(),
  maxSpeedKmh: z.number().nullable(),
  ascentM: z.number().nullable(),
  descentM: z.number().nullable(),
  avgHr: z.number().nullable(),
  maxHr: z.number().nullable(),
  avgPower: z.number().nullable(),
  maxPower: z.number().nullable(),
  avgCadence: z.number().nullable(),
  recordCount: z.number(),
  lapCount: z.number(),
  sportName: z.string().nullable(),
  deviceNameBefore: z.string().nullable(),
  deviceNameAfter: z.string().nullable(),
  garminProduct: z.number().nullable(),
  manufacturer: z.number().nullable(),
});

const appliedRepairSchema = z.object({
  id: z.string(),
  title: z.string(),
  count: z.number(),
  description: z.string(),
});

const sdkCheckSchema = z.object({
  status: z.enum(["pass", "warn", "fail", "unavailable"]),
  sdkVersion: z.string(),
  profileVersion: z.string().nullable(),
  isFit: z.boolean().nullable(),
  integrityOk: z.boolean().nullable(),
  decodeErrorCount: z.number(),
  decodeErrors: z.array(z.string()),
  comparisons: z.array(z.string()),
  mismatches: z.array(z.string()),
  checkedAt: z.string(),
  readOnlyBackfill: z.boolean(),
});

const gpsCheckSchema = z.object({
  status: z.enum(["pass", "fail", "unavailable"]),
  gpsPointCountBefore: z.number(),
  gpsPointCountAfter: z.number(),
  recordCountBefore: z.number(),
  recordCountAfter: z.number(),
  altitudePointCountBefore: z.number(),
  altitudePointCountAfter: z.number(),
  protectedFieldCountBefore: z.number(),
  protectedFieldCountAfter: z.number(),
  mismatchCount: z.number(),
  maxCoordinateDeviationSemicircles: z.number(),
  maxAltitudeDeviationRaw: z.number(),
  beforeHash: z.string(),
  afterHash: z.string(),
  firstMismatch: z.string().nullable(),
  evidence: z.string(),
});

const trackPointSchema = z.object({
  i: z.number(),
  elapsedSec: z.number(),
  km: z.number().nullable(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  speedKmh: z.number().nullable(),
  power: z.number().nullable(),
  hr: z.number().nullable(),
  grade: z.number().nullable(),
  altitude: z.number().nullable(),
  cadence: z.number().nullable(),
  gpsSegmentId: z.number().nullable(),
  recordedGrade: z.number().nullable(),
  secondIndex: z.number(), secondCount: z.number(),
  repairedFields: z.array(z.enum(["power","hr","speed","grade","cadence"])),
  repaired: z.boolean(),
});

const trackSchema = z.object({
  capped: z.boolean(),
  coverageLimited: z.boolean(),
  duplicateSeconds: z.object({
    seconds: z.number(), extra: z.number(), moving: z.number(),
    adjacent: z.object({count:z.number(), different:z.number()}),
    firstPerSecond: z.object({count:z.number(), different:z.number()}),
  }).nullable(),
  gradeSource: z.enum(["recorded","derived","none"]),
  hasGps: z.boolean(),
  gpsPointCount: z.number(),
  totalPoints: z.number(),
  shownPoints: z.number(),
  downsampled: z.boolean(),
  repairedPointCount: z.number(),
  bounds: z
    .object({
      minLat: z.number(),
      maxLat: z.number(),
      minLon: z.number(),
      maxLon: z.number(),
    })
    .nullable(),
  points: z.array(trackPointSchema),
});

const weatherSchema = z.object({
  status: z.enum(["existing", "added", "not_added"]),
  count: z.number(),
  sampledCount: z.number().nullable(),
  startTimeUtc: z.string().nullable(),
  endTimeUtc: z.string().nullable(),
  tempMinC: z.number().nullable(),
  tempMaxC: z.number().nullable(),
  conditions: z.array(z.string()),
  source: z.string().nullable(),
  isForecast: z.boolean(),
  reason: z.string().nullable(),
  entries: z.array(
    z.object({
      timeUtc: z.string(),
      temperatureC: z.number().nullable(),
      feelsLikeC: z.number().nullable(),
      conditionLabel: z.string().nullable(),
      windSpeedKmh: z.number().nullable(),
      windDirectionDeg: z.number().nullable(),
      humidityPct: z.number().nullable(),
      precipProbPct: z.number().nullable(),
      precipitationMm: z.number().nullable(),
    }),
  ),
});

const reportSchema = z.object({
  parseError: z.string().nullable(),
  sdkCheck: sdkCheckSchema.nullable(),
  gpsCheck: gpsCheckSchema.nullable(),
  weather: weatherSchema.nullable(),
  summary: summarySchema,
  checks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: checkStatusSchema,
      evidence: z.string(),
      details: z.array(z.string()),
      problems: z.array(z.string()),
      notices: z.array(z.string()).optional(),
      gate: z.boolean(),
    }),
  ),
  simChanges: z.array(
    z.object({ where: z.string(), before: z.string(), after: z.string() }),
  ),
  simScanBefore: z.number(),
  simScanAfter: z.number(),
  rawScanAfter: z.number(),
  hasSimFields: z.boolean(),
  verdict: checkStatusSchema,
  verdictReasons: z.array(z.string()),
  slopeGate: z.boolean(),
  slopeIssues: z.array(z.string()),
  repairPlan: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      count: z.number(),
      fixable: z.boolean(),
      description: z.string(),
      meterSegments: z.array(z.string()),
      confidence: z.enum(["high", "medium", "low"]),
      defaultSelected: z.boolean(),
    }),
  ),
  repairPlanVersion: z.number(),
  metrics: z.object({
    problemMeters: z.number().nullable(),
    over5Meters: z.number().nullable(),
    uphillZeroPowerMeters: z.number().nullable(),
    hrJumpCount: z.number(),
    pauseNonZeroCount: z.number(),
    startJumpCount: z.number(),
  }),
  meterSummary: z
    .object({
      totalMeters: z.number(),
      checkedMeters: z.number(),
      meanAbsDiff: z.number().nullable(),
      over5Meters: z.number(),
      over10Meters: z.number(),
      over5Pct: z.number(),
      over10Pct: z.number(),
      worstDiff: z.number().nullable(),
      worstAtKm: z.number().nullable(),
      jumpMeters: z.number(),
      uphillZeroPowerMeters: z.number(),
      steepFastMeters: z.number(),
      pauseMeters: z.number(),
      driftSegments: z.array(
        z.object({
          startKm: z.number(),
          endKm: z.number(),
          driftM: z.number(),
        }),
      ),
      smoothingNote: z.string(),
      perKm: z.array(
        z.object({
          km: z.number(),
          avgGrade: z.number().nullable(),
          maxGrade: z.number().nullable(),
          minGrade: z.number().nullable(),
          ascentM: z.number(),
          descentM: z.number(),
          problemMeters: z.number(),
          over5Meters: z.number(),
          avgSpeedKmh: z.number().nullable(),
        }),
      ),
    })
    .nullable(),
});

const repairLogSchema = z.array(
  z.object({
    at: z.string(),
    summary: z.string(),
    applied: z.array(appliedRepairSchema),
    // Provenance of the entry, written for every new entry from
    // 2026-12-12 on: "auto-high" = upload-time high-confidence
    // auto-repair, "manual" = items the user ticked in the repair
    // plan, "undo" = undo. Legacy entries have no source; the client
    // uses that plus the verified record-11 signature to label the
    // one pre-upgrade auto-repair misuse without ever mislabelling a
    // medium repair the user ticks from now on.
    source: z.enum(["auto-high", "manual", "undo"]).optional(),
  }),
);

const recordSchema = z.object({
  id: z.number(),
  originalFilename: z.string(),
  correctedFilename: z.string(),
  fileSize: z.number(),
  verdict: checkStatusSchema,
  status: queueStatusSchema,
  held: z.boolean(),
  slopeGate: z.boolean(),
  summary: summarySchema,
  report: reportSchema,
  detailUrl: z.string().nullable(),
  uploadError: z.string().nullable(),
  hasCorrected: z.boolean(),
  version: z.number(),
  hasPrevious: z.boolean(),
  duplicateOfId: z.number().nullable(),
  repairLog: repairLogSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  uploadedAt: z.string().nullable(),
  uploadStartedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  statusBeforeCancel: queueStatusSchema.nullable(),
  scheduledUploadAt: z.string().nullable(),
  scheduleTimezone: z.string().nullable(),
  scheduleLocalEnd: z.string().nullable(),
  scheduleBeijingEnd: z.string().nullable(),
  scheduleSource: z.string().nullable(),
  scheduleCronId: z.string().nullable(),
  scheduleState: z.enum(["creating", "created"]).nullable(),
  scheduleError: z.string().nullable(),
  handedOverAt: z.string().nullable(),
  // Derived trigger renderings (scheduledUploadAt = end + 5 min).
  scheduleTriggerBeijing: z.string().nullable(),
  scheduleTriggerLocal: z.string().nullable(),
  uploadRetryCount: z.number(),
  wechatNotifiedAt: z.string().nullable(),
  wechatNotifyError: z.string().nullable(),
  successWechatNotifiedAt: z.string().nullable(),
  successWechatNotifyError: z.string().nullable(),
  sideChatNotifiedAt: z.string().nullable(),
  sideChatNotifyError: z.string().nullable(),
  failureSideChatNotifiedAt: z.string().nullable(),
  failureSideChatNotifyError: z.string().nullable(),
});

const listRecordSchema = recordSchema.omit({
  report:true, repairLog:true, fileSize:true, cancelledAt:true, statusBeforeCancel:true,
  createdAt:true, uploadedAt:true, uploadStartedAt:true, uploadRetryCount:true,
  scheduleCronId:true, scheduleSource:true, scheduleTimezone:true, scheduleLocalEnd:true,
  scheduleBeijingEnd:true, scheduleTriggerLocal:true,
}).extend({
  summary: summarySchema.pick({ startTimeUtc:true, startTimeBeijing:true, distanceKm:true,
    timerSec:true, avgSpeedKmh:true, ascentM:true, avgHr:true, avgPower:true }),
  view: z.object({
    eligible:z.boolean(), stage:z.string(), statusLabel:z.string(),
    display:z.object({ category:z.string(), kind:z.enum(["ok","warn","bad"]), label:z.string() }),
    gpsPassed:z.boolean(), hardFailure:z.string().nullable(), sdkUnavailable:z.boolean(),
    conclusion:z.string(), fixable:z.number(), confirmationCount:z.number(),
    unfixableCount:z.number(), appliedCount:z.number(), flagged:z.number(), passed:z.number(),
    hasPlan:z.boolean(), importantProblem:z.string().nullable(),
    trend:z.object({problemMeters:z.number().nullable(), pct:z.number().nullable(),
      totalMeters:z.number().nullable(), uphillZeroPowerMeters:z.number().nullable(),
      over5Meters:z.number().nullable()}),
    elevation:z.array(z.number()), problems:z.array(z.number()),
  }),
});

const repairDetailSchema = z.object({
  beforeSummary: summarySchema,
  afterSummary: summarySchema,
  segments: z.array(
    z.object({
      startKm: z.number().nullable(),
      endKm: z.number().nullable(),
      startElapsedSec: z.number(),
      durationSec: z.number(),
      pointCount: z.number(),
      changes: z.array(
        z.object({
          field: z.enum(["power", "hr", "grade", "speed", "cadence"]),
          label: z.string(),
          unit: z.string(),
          before: z.array(z.number().nullable()),
          after: z.array(z.number().nullable()),
        }),
      ),
    }),
  ),
  series: z.array(
    z.object({
      km: z.number().nullable(),
      elapsedSec: z.number(),
      speedKmh: z.number().nullable(),
      power: z.number().nullable(),
      hr: z.number().nullable(),
      grade: z.number().nullable(),
      repaired: z.boolean(),
      powerBefore: z.number().nullable(),
      hrBefore: z.number().nullable(),
      gradeBefore: z.number().nullable(),
      speedBefore: z.number().nullable(),
    }),
  ),
  changedPointCount: z.number(),
});

export type RecordOut = z.infer<typeof recordSchema>;
type RepairLog = z.infer<typeof repairLogSchema>;
// Row shape for list/detail responses. correctedData is carried only so a
// legacy report (stored before repair plans existed) can be re-analyzed
// on the fly for display; it is never sent to the client.
type RowMeta = Omit<
  typeof schema.fitRecords.$inferSelect,
  "originalData" | "correctedData" | "previousData"
> & {
  hasCorrected: boolean;
  originalData: Buffer;
  correctedData: Buffer | null;
  duplicateOfId: number | null;
};

const metaColumns = {
  id: schema.fitRecords.id,
  uploadTaskId: schema.fitRecords.uploadTaskId,
  originalFilename: schema.fitRecords.originalFilename,
  correctedFilename: schema.fitRecords.correctedFilename,
  fileSize: schema.fitRecords.fileSize,
  verdict: schema.fitRecords.verdict,
  status: schema.fitRecords.status,
  held: schema.fitRecords.held,
  slopeGate: schema.fitRecords.slopeGate,
  summaryJson: schema.fitRecords.summaryJson,
  reportJson: schema.fitRecords.reportJson,
  detailUrl: schema.fitRecords.detailUrl,
  uploadError: schema.fitRecords.uploadError,
  previousFilename: schema.fitRecords.previousFilename,
  repairLogJson: schema.fitRecords.repairLogJson,
  version: schema.fitRecords.version,
  createdAt: schema.fitRecords.createdAt,
  updatedAt: schema.fitRecords.updatedAt,
  uploadedAt: schema.fitRecords.uploadedAt,
  uploadStartedAt: schema.fitRecords.uploadStartedAt,
  statusBeforeCancel: schema.fitRecords.statusBeforeCancel,
  cancelledAt: schema.fitRecords.cancelledAt,
  scheduledUploadAt: schema.fitRecords.scheduledUploadAt,
  scheduleTimezone: schema.fitRecords.scheduleTimezone,
  scheduleLocalEnd: schema.fitRecords.scheduleLocalEnd,
  scheduleBeijingEnd: schema.fitRecords.scheduleBeijingEnd,
  scheduleSource: schema.fitRecords.scheduleSource,
  scheduleCronId: schema.fitRecords.scheduleCronId,
  scheduleState: schema.fitRecords.scheduleState,
  scheduleError: schema.fitRecords.scheduleError,
  handedOverAt: schema.fitRecords.handedOverAt,
  uploadRetryCount: schema.fitRecords.uploadRetryCount,
  wechatNotifiedAt: schema.fitRecords.wechatNotifiedAt,
  wechatNotifyError: schema.fitRecords.wechatNotifyError,
  successWechatNotifiedAt: schema.fitRecords.successWechatNotifiedAt,
  successWechatNotifyError: schema.fitRecords.successWechatNotifyError,
  sideChatNotifiedAt: schema.fitRecords.sideChatNotifiedAt,
  sideChatNotifyError: schema.fitRecords.sideChatNotifyError,
  failureSideChatNotifiedAt: schema.fitRecords.failureSideChatNotifiedAt,
  failureSideChatNotifyError: schema.fitRecords.failureSideChatNotifyError,
};

// Reports stored before the scheduled-upload rule lack the end-time
// summary fields; default them instead of failing response checks.
function normalizeSummary(summary: FitSummary): FitSummary {
  return {
    ...summary,
    endTimeUtc: summary.endTimeUtc ?? null,
    endTimeBeijing: summary.endTimeBeijing ?? null,
    endTimeLocal: summary.endTimeLocal ?? null,
    endTimezone: summary.endTimezone ?? null,
    endTimezoneSource: summary.endTimezoneSource ?? null,
    endTimeSource: summary.endTimeSource ?? null,
  };
}

// Stock records stored before the end-time fields existed: fill the
// end-time summary read-only from the stored corrected file (local
// rendering via the file's own UTC offset; no network, no status or
// file change, never triggers scheduling/upload).
function fillEndSummary(
  summary: FitSummary,
  correctedData: Buffer | null,
): FitSummary {
  if (summary.endTimeBeijing || !correctedData) return summary;
  const end = getActivityEndInfo(new Uint8Array(correctedData));
  if (!end) return summary;
  return {
    ...summary,
    endTimeUtc: `${fmtInTz(end.endEpochMs, "UTC")} UTC`,
    endTimeBeijing: `${fmtInTz(end.endEpochMs, "Asia/Shanghai")}（北京时间）`,
    endTimeLocal:
      end.localOffsetSec !== null
        ? fmtInTz(end.endEpochMs + end.localOffsetSec * 1000, "UTC")
        : summary.endTimeLocal,
    endTimezoneSource:
      end.localOffsetSec !== null
        ? "activity.local_timestamp 偏移推算"
        : summary.endTimezoneSource,
    endTimeSource: end.source,
  };
}

function parseRepairLog(json: string): RepairLog {
  try {
    const parsed = repairLogSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

// Reports stored before repair plans / graded slope gate existed are
// re-analyzed from the stored corrected file so the record immediately
// shows a repair plan and the new gate grading. The stored row itself is
// only rewritten when the user repairs, undoes, or re-checks.
function legacyReport(raw: Partial<FitReport>) {
  return (
    !raw.repairPlan ||
    raw.meterSummary === undefined ||
    !raw.metrics ||
    raw.meterSummary?.pauseMeters === undefined ||
    (raw.repairPlan ?? []).some(
      (i) => !Array.isArray(i.meterSegments) || !i.confidence,
    ) ||
    (raw.checks ?? []).some(
      (c) => !Array.isArray(c.problems) || typeof c.gate !== "boolean",
    )
  );
}

type ReportRow = RowMeta | (Omit<RowMeta, "originalData" | "correctedData"> & {
  originalData: null;
  correctedData: null;
});
function normalizeReport(row: ReportRow, raw = JSON.parse(row.reportJson) as Partial<FitReport>): FitReport {
  const isLegacy = legacyReport(raw);
  if (isLegacy && row.correctedData) {
    const fresh = analyzeFit(new Uint8Array(row.correctedData)).report;
    // Absolute check: original upload vs current corrected file, so a
    // legacy record proves its track was never touched.
    return withGpsIntegrityCheck(
      fresh,
      new Uint8Array(row.originalData),
      new Uint8Array(row.correctedData),
    );
  }
  const report = raw as FitReport;
  const normalized: FitReport = {
    ...report,
    summary: fillEndSummary(normalizeSummary(report.summary), row.correctedData),
    sdkCheck: report.sdkCheck ?? null,
    gpsCheck: report.gpsCheck ?? null,
    weather: report.weather ?? null,
    checks: (report.checks ?? []).map((c) => ({
      ...c,
      problems: c.problems ?? [],
      gate: c.gate ?? false,
    })),
    repairPlan: (report.repairPlan ?? []).map((i) => ({
      ...i,
      meterSegments: i.meterSegments ?? [],
    })),
    repairPlanVersion: report.repairPlanVersion ?? 1,
    meterSummary: report.meterSummary ?? null,
  };
  // Repair-plan refresh (read-only): a stored report from an older
  // check caliber is merged with a fresh analysis of the stored
  // corrected file. v2 (2026-12-12) moved the slope checks to the
  // true-coasting gate exclusion; v3 (2026-12-12, Spain sample) adds
  // altitude-derived grade for no-grade files plus the altitude-cliff,
  // ascent cross-check, provenance-trace, and synthetic-feature checks;
  // v4 adds batch course_point provenance plus pause-event and
  // pause-HR-recovery reconciliation; v5 adds start-HR rise,
  // cadence/power switch transitions, repeated stop/start templates,
  // and report-only constant-altitude / critical-grade notices, so a
  // record uploaded before the
  // upgrade shows the misses without a
  // re-upload. Only those checks, the slope gate, verdict, and repair
  // plan move. The stored row, queue status, schedule, simChanges
  // (device correction history), weather, GPS, and SDK evidence are all
  // untouched; nothing is scheduled or uploaded by viewing the record.
  // The row itself is rewritten only when the user repairs/re-checks.
  if (normalized.repairPlanVersion !== REPAIR_PLAN_VERSION && row.correctedData) {
    const fresh = analyzeFit(new Uint8Array(row.correctedData)).report;
    const refreshedIds = new Set([
      "slope",
      "altitude-cliff",
      "ascent",
      "speed-slope",
      "pause-events",
      "pause-hr-recovery",
      "start-hr-rise",
      "cadence-power-switches",
      "stop-start-template",
      "constant-altitude",
      "critical-grade",
      "cross",
      "provenance",
      "synthetic",
    ]);
    const storedById = new Map(normalized.checks.map((c) => [c.id, c]));
    // Fresh order, stored evidence for everything not refreshed (the
    // GPS check must stay the original-vs-corrected comparison, never
    // the fresh corrected-vs-itself one), then stored-only checks
    // (weather, SDK) appended.
    const mergedChecks = fresh.checks.map((c) =>
      refreshedIds.has(c.id) ? c : (storedById.get(c.id) ?? c),
    );
    for (const c of normalized.checks) {
      if (!mergedChecks.some((m) => m.id === c.id)) mergedChecks.push(c);
    }
    normalized.checks = mergedChecks;
    normalized.verdict = mergedChecks.some((c) => c.status === "fail")
      ? "fail"
      : mergedChecks.some((c) => c.status === "warn")
        ? "warn"
        : "pass";
    normalized.verdictReasons = mergedChecks
      .filter((c) => c.status !== "pass")
      .map(
        (c) =>
          `${c.title}${c.status === "fail" ? "不通过" : "警告"}：${c.problems.length > 0 ? c.problems.join("；") : c.evidence}`,
      );
    normalized.slopeGate = fresh.slopeGate;
    normalized.slopeIssues = fresh.slopeIssues;
    normalized.repairPlan = fresh.repairPlan;
    normalized.meterSummary = fresh.meterSummary;
    normalized.repairPlanVersion = REPAIR_PLAN_VERSION;
  }
  if (!normalized.gpsCheck && row.correctedData) {
    return withGpsIntegrityCheck(
      normalized,
      new Uint8Array(row.originalData),
      new Uint8Array(row.correctedData),
    );
  }
  return normalized;
}


// Retain historical device edits and weather provenance across an explicit
// recheck. New uploads never generate device changes.
function preserveCorrectionHistory(
  report: FitReport,
  storedReportJson: string | null | undefined,
): FitReport {
  if (!storedReportJson) return report;
  let stored: Partial<FitReport>;
  try {
    stored = JSON.parse(storedReportJson) as Partial<FitReport>;
  } catch {
    return report;
  }
  let out = report;
  if (
    out.simChanges.length === 0 &&
    Array.isArray(stored.simChanges) &&
    stored.simChanges.length > 0
  ) {
    out = {
      ...out,
      simChanges: stored.simChanges,
      simScanBefore: stored.simScanBefore ?? out.simScanBefore,
      hasSimFields: stored.hasSimFields ?? out.hasSimFields,
      summary: {
        ...out.summary,
        deviceNameBefore:
          stored.summary?.deviceNameBefore ?? out.summary.deviceNameBefore,
      },
    };
  }
  if (
    out.weather?.status === "existing" &&
    stored.weather?.status === "added" &&
    stored.weather.count === out.weather.count
  ) {
    out = { ...out, weather: stored.weather };
  }
  return out;
}

function toRecordOut(row: ReportRow, raw?: Partial<FitReport>): RecordOut {
  // One current-check caliber (PERF-05, 2026-12-14): the normalized
  // report owns the displayed verdict and slope gate for every row,
  // not only legacy rows. Queue status, handover and schedule stay
  // exactly as stored — viewing never moves, schedules, or uploads a
  // record, and a current warning can truthfully coexist with an
  // original schedule.
  const report = normalizeReport(row, raw);
  return {
    id: row.id,
    originalFilename: row.originalFilename,
    correctedFilename: row.correctedFilename,
    fileSize: row.fileSize,
    verdict: report.verdict,
    status: row.status,
    held: row.held,
    slopeGate: report.slopeGate,
    summary: report.summary,
    report,
    detailUrl: row.detailUrl,
    uploadError: row.uploadError,
    hasCorrected: row.hasCorrected,
    version: row.version,
    hasPrevious: row.previousFilename !== null,
    duplicateOfId: row.duplicateOfId,
    repairLog: parseRepairLog(row.repairLogJson),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    uploadedAt: row.uploadedAt ? row.uploadedAt.toISOString() : null,
    uploadStartedAt: row.uploadStartedAt
      ? row.uploadStartedAt.toISOString()
      : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    statusBeforeCancel: row.statusBeforeCancel,
    scheduledUploadAt: row.scheduledUploadAt
      ? row.scheduledUploadAt.toISOString()
      : null,
    scheduleTimezone: row.scheduleTimezone,
    scheduleLocalEnd: row.scheduleLocalEnd,
    scheduleBeijingEnd: row.scheduleBeijingEnd,
    scheduleSource: row.scheduleSource,
    scheduleCronId: row.scheduleCronId,
    scheduleState: row.scheduleState,
    scheduleError: row.scheduleError,
    handedOverAt: row.handedOverAt ? row.handedOverAt.toISOString() : null,
    scheduleTriggerBeijing: row.scheduledUploadAt
      ? fmtInTz(row.scheduledUploadAt.getTime(), "Asia/Shanghai")
      : null,
    scheduleTriggerLocal:
      row.scheduledUploadAt && row.scheduleTimezone
        ? fmtInTz(row.scheduledUploadAt.getTime(), row.scheduleTimezone)
        : null,
    uploadRetryCount: row.uploadRetryCount,
    wechatNotifiedAt: row.wechatNotifiedAt
      ? row.wechatNotifiedAt.toISOString()
      : null,
    wechatNotifyError: row.wechatNotifyError,
    successWechatNotifiedAt: row.successWechatNotifiedAt
      ? row.successWechatNotifiedAt.toISOString()
      : null,
    successWechatNotifyError: row.successWechatNotifyError,
    sideChatNotifiedAt: row.sideChatNotifiedAt
      ? row.sideChatNotifiedAt.toISOString()
      : null,
    // Legacy rows stored a main-chat failure here before the channel
    // moved to the 骑行空间 side chat; label it as history instead of
    // showing it as a side-chat failure.
    sideChatNotifyError: row.sideChatNotifyError?.startsWith("主聊天")
      ? "旧主聊天通知未发出（现已改微信+骑行空间旁聊，不再补发主聊天）"
      : row.sideChatNotifyError,
    failureSideChatNotifiedAt: row.failureSideChatNotifiedAt
      ? row.failureSideChatNotifiedAt.toISOString()
      : null,
    failureSideChatNotifyError: row.failureSideChatNotifyError,
  };
}

async function loadMeta(ctx: Ctx, id: number): Promise<RowMeta | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select({
      ...metaColumns,
      originalData: schema.fitRecords.originalData,
      correctedData: schema.fitRecords.correctedData,
    })
    .from(schema.fitRecords)
    .where(eq(schema.fitRecords.id, id))
    .limit(1);
  if (!row) return null;
  return {
    ...row,
    hasCorrected: row.correctedData !== null,
    duplicateOfId: null,
  };
}

// Suspected duplicate: an earlier record with the same start time and a
// distance within 0.05 km.
function duplicateOf(
  id: number,
  summary: FitSummary,
  all: { id: number; summary: FitSummary }[],
): number | null {
  if (!summary.startTimeUtc || summary.distanceKm === null) return null;
  const match = all
    .filter(
      (o) =>
        o.id < id &&
        o.summary.startTimeUtc === summary.startTimeUtc &&
        o.summary.distanceKm !== null &&
        Math.abs(o.summary.distanceKm - (summary.distanceKm ?? 0)) < 0.05,
    )
    .sort((a, b) => a.id - b.id)[0];
  return match ? match.id : null;
}

export async function loadRecordOut(ctx: Ctx, id: number): Promise<RecordOut | null> {
  const meta = await loadMeta(ctx, id);
  if (!meta) return null;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({ id: schema.fitRecords.id, summaryJson: schema.fitRecords.summaryJson })
    .from(schema.fitRecords);
  const all = rows.map((r) => ({
    id: r.id,
    summary: JSON.parse(r.summaryJson) as FitSummary,
  }));
  meta.duplicateOfId = duplicateOf(
    meta.id,
    JSON.parse(meta.summaryJson) as FitSummary,
    all,
  );
  return toRecordOut(meta);
}

function statusForReport(
  report: FitReport,
  held: boolean,
): "pending_confirm" | "pending_upload" {
  if (held) return "pending_confirm";
  // Handover rule: an all-pass record stops in pending_upload （待交付）
  // and waits for the user to tap 「交给小小v」; warn (including slope
  // gate / SDK / weather warnings) and fail stop in pending_confirm.
  return report.slopeGate || report.verdict !== "pass"
    ? "pending_confirm"
    : "pending_upload";
}

// Countdown rule (2026-12-12, id=8): schedule fields are only ever set
// by the handover branch, so any transition back to pending_confirm /
// pending_upload for a record that was not already handed-over-and-
// scheduled must clear them (and the handover stamp) in the same
// update — a stale scheduledUploadAt must never let the UI render a
// countdown for a record the user has not handed over.
const clearedScheduleFields = {
  scheduledUploadAt: null,
  scheduleTimezone: null,
  scheduleLocalEnd: null,
  scheduleBeijingEnd: null,
  scheduleSource: null,
  scheduleCronId: null,
  scheduleState: null,
  handedOverAt: null,
} as const;

// GPS hard gate before a record may enter / stay in the upload queue.
// Compares the untouched original against the current corrected file; on
// any mismatch the record is forced back to pending_confirm with a failing
// verdict and the caller gets a loud error. This overrides the user's
// slope-gate confirm: a changed track can never be uploaded.
async function enforceGpsGate(ctx: Ctx, meta: RowMeta): Promise<void> {
  if (!meta.correctedData) return;
  const gps = compareGpsIntegrity(
    new Uint8Array(meta.originalData),
    new Uint8Array(meta.correctedData),
  );
  if (gps.status === "pass") return;
  const report = withGpsIntegrityCheck(
    normalizeReport(meta),
    new Uint8Array(meta.originalData),
    new Uint8Array(meta.correctedData),
  );
  const db = ctx.db<typeof schema>();
  const changed = await db
    .update(schema.fitRecords)
    .set({
      status: "pending_confirm",
      held: false,
      verdict: "fail",
      slopeGate: report.slopeGate,
      summaryJson: JSON.stringify(report.summary),
      reportJson: JSON.stringify(report),
      uploadError: gps.evidence,
      uploadStartedAt: null,
      ...clearedScheduleFields,
      scheduleError: null,
      updatedAt: new Date(),
    })
    .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
  if (!changed.length) throw new RecordChanged();
  ctx.invalidateQueries();
  throw new Error(
    `GPS 轨迹硬校验不通过，禁止上传：${gps.evidence}这条已停在待确认，不会进待交付队列。`,
  );
}

// Official SDK hard gate (2026-12-12 overall-logic pass): a fresh
// @garmin/fitsdk decode failure / key-field mismatch blocks every
// queue entry — manual handover, confirm, batch, scheduled fire —
// exactly like the GPS gate. The record is parked in pending_confirm
// with verdict fail and schedule fields cleared; the user's
// warn-confirm tap does NOT override an SDK failure. "unavailable"
// (SDK itself threw) never blocks and is never labelled a pass.
async function enforceSdkGate(ctx: Ctx, meta: RowMeta): Promise<void> {
  if (!meta.correctedData) return;
  const report = normalizeReport(meta);
  const sdk = runSdkCheck(new Uint8Array(meta.correctedData), report, false);
  if (sdk.status !== "fail") return;
  const merged = withSdkCheck(report, sdk);
  const db = ctx.db<typeof schema>();
  const changed = await db
    .update(schema.fitRecords)
    .set({
      status: "pending_confirm",
      held: false,
      verdict: "fail",
      slopeGate: merged.slopeGate,
      summaryJson: JSON.stringify(merged.summary),
      reportJson: JSON.stringify(merged),
      uploadError: `官方 SDK 校验不通过：${sdk.mismatches.join("；") || sdk.decodeErrors.join("；")}`,
      uploadStartedAt: null,
      ...clearedScheduleFields,
      scheduleError: null,
      updatedAt: new Date(),
    })
    .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
  if (!changed.length) throw new RecordChanged();
  ctx.invalidateQueries();
  throw new Error(
    `官方 SDK 校验不通过，禁止上传：${sdk.mismatches.join("；") || sdk.decodeErrors.join("；")}。这条已停在待确认，不会进待交付队列，确认交付也不能绕过。`,
  );
}

function deliveryRecord(
  meta: RowMeta,
  report: FitReport = normalizeReport(meta),
): DeliveryRecordLike {
  return {
    status: meta.status,
    held: meta.held,
    hasCorrected: meta.hasCorrected,
    verdict: report.verdict,
    slopeGate: report.slopeGate,
    handedOverAt: meta.handedOverAt,
    scheduledUploadAt: meta.scheduledUploadAt,
    report,
  };
}

type Source = "manual" | "batch" | "automatic";

// Both reads are side-effect free. A stale ID must never park a scheduled
// or held record via the manual hard-gate error handlers.
function currentBatchCandidate(meta: RowMeta, source: Exclude<Source, "manual">) {
  if (meta.status !== "pending_upload") return { reason: `当前状态为 ${meta.status}，已跳过` };
  if (meta.held) return { reason: "这条已暂缓，已跳过" };
  if (!meta.correctedData) return { reason: "缺少修正版，已跳过" };
  if (source === "automatic" && meta.handedOverAt) return { reason: "已交付，跳过自动交付" };
  if (meta.verdict !== "pass" || meta.slopeGate) return { reason: "当前有警告、不通过或坡度门，需逐条确认" };
  const stored = normalizeReport(meta);
  const eligibility = batchEligibility(deliveryRecord(meta, stored));
  if (!eligibility.eligible) return { reason: eligibility.reason };
  const bytes = new Uint8Array(meta.correctedData);
  const fresh = withGpsIntegrityCheck(
    withSdkCheck(stored, runSdkCheck(bytes, stored, false)),
    new Uint8Array(meta.originalData), bytes,
  );
  return { record: deliveryRecord(meta, fresh) };
}

// No migration: only newly claimed rows get a tagged attempt UUID. The
// platform task ID is appended after spawn and is not the correlation key.
function attemptOf(row: {uploadTaskId: string | null}) {
  return /^fit-v1:([a-f0-9-]{36}):/.exec(row.uploadTaskId ?? "")?.[1];
}
function attemptToken(id: string) { return "fit-v1:" + id + ":"; }
function sameAttempt(meta: Pick<RowMeta,"id"|"uploadTaskId">) {
  const r = schema.fitRecords;
  const id = attemptOf(meta);
  return and(eq(r.id,meta.id), id ? like(r.uploadTaskId,attemptToken(id)+"%") :
    meta.uploadTaskId === null ? isNull(r.uploadTaskId) : eq(r.uploadTaskId,meta.uploadTaskId));
}
function inFlight(meta: RowMeta) {
  const r = schema.fitRecords;
  return and(sameAttempt(meta),eq(r.status,"uploading"),eq(r.uploadRetryCount,meta.uploadRetryCount),
    meta.uploadStartedAt ? eq(r.uploadStartedAt,meta.uploadStartedAt) : isNull(r.uploadStartedAt));
}
class RecordChanged extends Error {
  constructor() { super("记录已变化，本次未提交，请刷新后核对"); }
}
type Revision = Pick<RowMeta, "id"|"version"|"updatedAt"|"status"|"held"|"reportJson"|
  "scheduledUploadAt"|"handedOverAt"|"uploadTaskId">;
function sameRevision(meta: Revision) {
  const r = schema.fitRecords;
  return and(sameAttempt(meta), eq(r.version,meta.version), eq(r.updatedAt,meta.updatedAt),
    eq(r.status,meta.status), eq(r.held,meta.held), eq(r.reportJson,meta.reportJson),
    meta.scheduledUploadAt ? eq(r.scheduledUploadAt,meta.scheduledUploadAt) : isNull(r.scheduledUploadAt),
    meta.handedOverAt ? eq(r.handedOverAt,meta.handedOverAt) : isNull(r.handedOverAt));
}
type DispatchSource = Source | "scheduled" | "retry";
function claimCondition(meta: RowMeta, source: DispatchSource) {
  const r = schema.fitRecords;
  const snapshot = sameRevision(meta);
  if (source === "manual") return snapshot;
  if (source === "retry") return and(snapshot,inFlight(meta),eq(r.uploadRetryCount,0));
  if (source === "scheduled") {
    if (meta.status !== "scheduled" || !meta.handedOverAt || meta.held ||
        !meta.scheduledUploadAt || meta.scheduledUploadAt.getTime() > Date.now())
      throw new RecordChanged();
    return snapshot;
  }
  return and(snapshot,eq(r.status,"pending_upload"),eq(r.held,false),eq(r.verdict,"pass"),eq(r.slopeGate,false));
}
function manualReset(meta: RowMeta) {
  return meta.status !== "upload_failed" ? {} : {
    uploadRetryCount: 0, wechatNotifiedAt: null, wechatNotifyError: null,
    successWechatNotifiedAt: null, successWechatNotifyError: null,
    sideChatNotifiedAt: null, sideChatNotifyError: null,
    failureSideChatNotifiedAt: null, failureSideChatNotifyError: null,
  };
}
function noticeArgs(meta: RowMeta) {
  return attemptOf(meta) ? "attemptId=" + attemptOf(meta) + "、" : "";
}

function fixableCount(report: FitReport): number {
  return report.repairPlan
    .filter((item) => item.fixable)
    .reduce((acc, item) => acc + item.count, 0);
}

// Immediate iGPSport import dispatch (activity end already passed, or a
// due scheduled record). Caller has already passed the GPS hard gate.
async function dispatchImmediateUpload(
  ctx: Ctx,
  meta: RowMeta,
  source: DispatchSource,
  attemptId: string = crypto.randomUUID(),
): Promise<{ dispatched: boolean; message: string }> {
  const db = ctx.db<typeof schema>();
  if (!meta.correctedData) throw new Error("缺少修正版");
  const token = attemptToken(attemptId);
  const retry = source === "retry";
  const summary = normalizeSummary(
    JSON.parse(meta.summaryJson) as FitSummary,
  );
  const claimed = await db
    .update(schema.fitRecords)
    .set({
      status: "uploading",
      ...manualReset(meta),
      ...(retry ? { uploadRetryCount: meta.uploadRetryCount + 1 } : {}),
      handedOverAt: meta.handedOverAt ?? new Date(),
      uploadTaskId: token,
      held: false,
      uploadError: null,
      scheduledUploadAt: null,
      scheduleTimezone: null,
      scheduleLocalEnd: null,
      scheduleBeijingEnd: null,
      scheduleSource: null,
      scheduleCronId: null,
      scheduleState: null,
      scheduleError: null,
      uploadStartedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(claimCondition(meta, source)).returning({ id: schema.fitRecords.id });
  if (!claimed.length) throw new RecordChanged();
  ctx.invalidateQueries();

  const attemptLabel =
    retry || (meta.status !== "upload_failed" && meta.uploadRetryCount > 0)
      ? `自动重试第 ${retry ? 1 : meta.uploadRetryCount} 次（首次导入失败后空间自动重试，只重试这一次）`
      : "首次导入";
  const message = [
    `「FIT 检查与上传」空间（slug: fit-jian-cha-yu-shang-chuan）把记录 #${meta.id} 交给小小v导入 iGPSport（用户点「交给小小v」/全自动开关触发/定时到点触发，活动结束+5分钟缓冲已到），本次是${attemptLabel}。请把最新修正/修复版 FIT 文件导入 iGPSport，并回写结果。不要为这条记录创建任何可见定时卡片。`,
    ``,
    `【记录信息】`,
    `- 记录 id：${meta.id}；修正版文件名：${meta.correctedFilename}（v${meta.version}）`,
    `- 开始时间：${summary.startTimeBeijing ?? summary.startTimeUtc ?? "未知"}`,
    `- 结束时间：${summary.endTimeBeijing ?? "未知"}`,
    `- 距离：${summary.distanceKm ?? "未知"} km；计时时长：${summary.timerSec ?? "未知"} 秒；均速：${summary.avgSpeedKmh ?? "未知"} km/h`,
    ``,
    `【步骤】`,
    `1. 调用本空间的 getCorrectedFile 动作（id=${meta.id}、attemptId=${attemptId}，若尝试过期立即停止）取最新版文件（base64），先核对返回的 gpsCheck.status 必须为 pass（GPS 轨迹与原文件逐点一致）；不是 pass 就停止、按失败回写，绝不导入。解码保存为本地 .fit 文件，文件名用返回的 filename。不要用旧版本，不要让用户下载。`,
    `2. 只用云端浏览器（绝不用用户手机浏览器）打开 https://app.igpsport.cn/sport/record ，用 Secure Vault 已保存的 iGPSport 登录（云浏览器此前已登录过，优先复用登录态）。`,
    `3. ${buildDedupeInstruction(summary.startTimeBeijing)}`,
    `4. 没找到重复的，就用 iGPSport 的导入功能上传第 1 步保存的 .fit 文件，等导入完成、记录出现在列表里，打开它的详情页确认距离/时长对得上，拿到详情链接。`,
    `5. 无论成败都必须调用本空间的 reportUploadResult 动作回写：两种结果都必须带 attemptId=${attemptId}，成功传 id=${meta.id}、success=true、detailUrl=<详情链接>；失败传 id=${meta.id}、success=false、error=<真实失败原因>。不要只在聊天里汇报而不回写，空间里的状态靠这次回写更新。失败回写后空间会自动重试一次（重试任务会另行派发），你不要自己再导第二遍；重试仍失败时空间会派发微信+骑行空间旁聊失败通知。成功回写后空间会自动派发微信+骑行空间旁聊成功通知（不通知主聊天）。两种情况你都不用另行通知用户，避免重复。`,
    `6. 如果登录失效且需要用户本人扫码/输验证码，不要反复重试，按失败回写并在 error 里写明需要用户处理什么。`,
  ].join("\n");

  let result: Awaited<ReturnType<typeof ctx.agent.spawnTask>>;
  try {
    result = await ctx.agent.spawnTask(message, {
      expectsAction: "reportUploadResult",
      dedupeKey: `igp-upload-${meta.id}-v${meta.version}-${attemptId}`,
    });
  } catch (e) {
    result = {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (!result.ok) {
    if (retry) return { dispatched: false, message: result.error };
    // Dispatch unavailable: this is handed over, not dispatched and
    // certainly not imported. Persist that exact stage in uploadError
    // so reopening the space still says 等待重新派发 instead of looking
    // like an ordinary un-handed 待交付 row.
    const waiting = `等待重新派发：已交付，但导入任务直接派发没成功（${result.error}）；还没有派发，也没有导入 iGPSport。`;
    await db
      .update(schema.fitRecords)
      .set({
        status: "pending_upload",
        uploadStartedAt: null,
        uploadError: waiting,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.fitRecords.id,meta.id), eq(schema.fitRecords.status,"uploading"),
        eq(schema.fitRecords.uploadTaskId,token)));
    ctx.invalidateQueries();
    return {
      dispatched: false,
      message: `${waiting}可再点「交给小小v」重新派发。`,
    };
  }
  await db
    .update(schema.fitRecords)
    .set({ uploadTaskId: token + result.taskId })
    .where(and(eq(schema.fitRecords.id,meta.id), eq(schema.fitRecords.status,"uploading"),
      eq(schema.fitRecords.uploadTaskId,token)));
  ctx.invalidateQueries();
  return {
    dispatched: true,
    message:
      "已交付并已派发导入任务，正在导入 iGPSport；结果回写前还不算已导入，传完这里会自动显示详情链接。",
  };
}

interface SchedulePlan {
  endEpochMs: number;
  // Trigger instant: end + 5 minute buffer.
  triggerEpochMs: number;
  timezone: string | null;
  localText: string | null;
  beijingText: string;
  triggerBeijingText: string;
  triggerLocalText: string | null;
  source: string;
}

// Compute the whole schedule before the file CAS. No transient pending
// row is visible to another dispatcher. Recheck never calls this helper.
async function scheduleAfterEdit(
  prev: {
    status: string;
    scheduledUploadAt: Date | null;
    scheduleTimezone: string | null;
    handedOverAt: Date | null;
  },
  newBytes: Uint8Array,
): Promise<Partial<typeof schema.fitRecords.$inferInsert>> {
  if (prev.status !== "scheduled" || !prev.handedOverAt) {
    return { ...clearedScheduleFields, scheduleError:
      prev.status === "scheduled" && prev.scheduledUploadAt ? "未交付，不会定时上传" : null };
  }
  if (!prev.scheduledUploadAt) return {};
  const end = getActivityEndInfo(newBytes);
  if (end && Math.abs(triggerEpochMs(end.endEpochMs)-prev.scheduledUploadAt.getTime()) <= 1000)
    return { status:"scheduled", held:false };
  if (!end || triggerEpochMs(end.endEpochMs) <= Date.now())
    return { status:"pending_upload", held:false, ...clearedScheduleFields,
      scheduleError:"文件修改后活动结束+5分钟缓冲已过（或结束时间无法判定），原定时已取消；点「交给小小v」直接传 iGPSport。" };
  const display = await resolveEndDisplay(end,prev.scheduleTimezone);
  return { status:"scheduled", held:false, scheduledUploadAt:new Date(triggerEpochMs(end.endEpochMs)),
    scheduleTimezone:display.timezone, scheduleLocalEnd:display.localText,
    scheduleBeijingEnd:display.beijingText, scheduleSource:`结束时间来源：${end.source}；${display.source}`,
    scheduleState:"created", scheduleCronId:null, scheduleError:null };
}

type UploadBranchMode =
  | "immediate"
  | "scheduled"
  | "already_scheduled"
  | "queued_fallback"
  | "already_uploading";

interface UploadBranchResult {
  record: RecordOut;
  dispatched: boolean;
  mode: UploadBranchMode;
  message: string;
}

// Internal entry shared by handlers and isolated transition tests.
export async function runUploadBranch(
  ctx: Ctx,
  id: number,
  source: Source,
): Promise<UploadBranchResult> {
    const meta = await loadMeta(ctx, id);
    if (!meta) throw new Error("记录不存在");
    if (meta.status === "cancelled")
      throw new Error("这条已取消，先恢复再上传");
    if (!meta.hasCorrected || !meta.correctedData)
      throw new Error("这条记录没有可上传的修正版文件");
    if (meta.status === "uploaded")
      throw new Error("这条已经上传 iGPSport，不用重复传");
    // GPS hard gate runs before any dispatch, schedule, or queue
    // fallback, even when the user confirmed a slope warning.
    if (source === "manual") {
      await enforceGpsGate(ctx, meta);
      await enforceSdkGate(ctx, meta);
    } else {
      const candidate = currentBatchCandidate(meta, source);
      if (!candidate.record) throw new Error(candidate.reason);
      const eligibility = batchEligibility(candidate.record);
      if (!eligibility.eligible) throw new Error(eligibility.reason);
    }
    const db = ctx.db<typeof schema>();
    const now = Date.now();
    // Stamp handover in the winning transition only.
    // Already scheduled: idempotent. A due schedule the minute poller
    // has not fired yet uploads now (the poller's re-read will then see
    // 上传中 and stand down); otherwise just report the schedule. Legacy
    // "creating" rows (pre-poller mechanism) are confirmed in place —
    // the poller fires them the same way.
    if (meta.status === "scheduled" && meta.scheduledUploadAt) {
      const dueMs = meta.scheduledUploadAt.getTime();
      if (dueMs > now) {
        if (meta.scheduleState !== "created" || !meta.handedOverAt) {
          const claimed = await db
            .update(schema.fitRecords)
            .set({ handedOverAt: meta.handedOverAt ?? new Date(now), scheduleState: "created", scheduleError: null, updatedAt: new Date() })
            .where(sameRevision(meta)).returning({id:schema.fitRecords.id});
          if (!claimed.length) throw new RecordChanged();
          ctx.invalidateQueries();
        }
        const record = await loadRecordOut(ctx, id);
        if (!record) throw new Error("记录不存在");
        return {
          record,
          dispatched: false,
          mode: "already_scheduled" as const,
          message: `已交付并已定时，尚未派发：活动北京时间 ${meta.scheduleBeijingEnd ?? ""} 结束，缓冲 5 分钟后北京时间 ${record.scheduleTriggerBeijing ?? ""} 才派发导入 iGPSport，不用重复点。`,
        };
      }
      // Trigger (end + 5 min) due but the poller has not fired yet:
      // upload now.
      const outcome = await dispatchImmediateUpload(ctx, meta, source);
      const record = await loadRecordOut(ctx, id);
      if (!record) throw new Error("记录不存在");
      return {
        record,
        dispatched: outcome.dispatched,
        mode: outcome.dispatched
          ? ("immediate" as const)
          : ("queued_fallback" as const),
        message: `定时触发时间（结束+5分钟）已到，${outcome.message}`,
      };
    }

    const startedMs = meta.uploadStartedAt?.getTime() ?? 0;
    const staleUploading =
      meta.status === "uploading" && now - startedMs > 30 * 60 * 1000;
    if (meta.status === "uploading" && !staleUploading) {
      const record = await loadRecordOut(ctx, id);
      if (!record) throw new Error("记录不存在");
      return {
        record,
        dispatched: false,
        mode: "already_uploading" as const,
        message: "导入任务已经派发，小小v正在导入 iGPSport；结果回写前还不算已导入，别重复点。",
      };
    }

    // The rule: read the activity end instant from the file itself.
    // Schedule while the trigger (end + 5 min buffer) is still future
    // — including the few minutes right after the end instant.
    const end = getActivityEndInfo(new Uint8Array(meta.correctedData));
    if (end && triggerEpochMs(end.endEpochMs) > now) {
      const summary = normalizeSummary(
        JSON.parse(meta.summaryJson) as FitSummary,
      );
      const display = await resolveEndDisplay(end, summary.endTimezone);
      const plan: SchedulePlan = {
        endEpochMs: end.endEpochMs,
        triggerEpochMs: triggerEpochMs(end.endEpochMs),
        timezone: display.timezone,
        localText: display.localText,
        beijingText: display.beijingText,
        triggerBeijingText: display.triggerBeijingText,
        triggerLocalText: display.triggerLocalText,
        source: `结束时间来源：${end.source}；${display.source}；触发=结束+5分钟缓冲`,
      };
      // Schedule in place: the space-internal minute poller
      // (fireDueScheduledUploads) fires this at the trigger instant.
      // No visible per-record cron card is ever created (user rule).
      const claimed = await db
        .update(schema.fitRecords)
        .set({
          status: "scheduled",
          ...manualReset(meta),
          handedOverAt: new Date(now),
          held: false,
          uploadError: null,
          scheduledUploadAt: new Date(plan.triggerEpochMs),
          scheduleTimezone: plan.timezone,
          scheduleLocalEnd: plan.localText,
          scheduleBeijingEnd: plan.beijingText,
          scheduleSource: plan.source,
          scheduleCronId: null,
          scheduleState: "created",
          scheduleError: null,
          updatedAt: new Date(),
        })
        .where(claimCondition(meta, source)).returning({ id: schema.fitRecords.id });
      if (!claimed.length) throw new Error("记录已变化，已跳过定时，请刷新后核对");
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, id);
      if (!record) throw new Error("记录不存在");
      const localLabel = plan.localText
        ? `当地 ${plan.localText}${plan.timezone ? `（终点时区 ${plan.timezone}）` : ""} 结束`
        : "活动结束时间已读到";
      return {
        record,
        dispatched: true,
        mode: "scheduled" as const,
        message: `${localLabel}，换算北京时间 ${plan.beijingText} 结束。已交付并已定时，尚未派发：缓冲 5 分钟后北京时间 ${plan.triggerBeijingText} 才派发导入 iGPSport，现在不会提前传。`,
      };
    }

    // End already passed (or unreadable): upload immediately.
    const outcome = await dispatchImmediateUpload(ctx, meta, source);
    const record = await loadRecordOut(ctx, id);
    if (!record) throw new Error("记录不存在");
    return {
      record,
      dispatched: outcome.dispatched,
      mode: outcome.dispatched
        ? ("immediate" as const)
        : ("queued_fallback" as const),
      message: end
        ? `活动已结束且 5 分钟缓冲已过，${outcome.message}`
        : `文件里读不到活动结束时间，按已结束处理，${outcome.message}`,
    };
}

// ---- Auto-handover switch (default off) ----
async function getAutoHandover(ctx: Ctx): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select({ autoHandover: schema.fitSettings.autoHandover })
    .from(schema.fitSettings)
    .where(eq(schema.fitSettings.id, 1))
    .limit(1);
  return row?.autoHandover ?? false;
}

// ---- High-confidence auto-repair switch (default ON, user rule
// 2026-12-12): on upload, high-confidence repairs apply automatically
// with average-speed preservation; medium waits for the user's
// checkbox, low is annotate-only. Flipping never touches stock.
async function getAutoRepairHigh(ctx: Ctx): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select({ autoRepairHigh: schema.fitSettings.autoRepairHigh })
    .from(schema.fitSettings)
    .where(eq(schema.fitSettings.id, 1))
    .limit(1);
  return row?.autoRepairHigh ?? true;
}

async function getTestNotifyState(
  ctx: Ctx,
): Promise<{ at: string | null; result: string | null }> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select({
      at: schema.fitSettings.lastTestNotifyAt,
      result: schema.fitSettings.lastTestNotifyResult,
    })
    .from(schema.fitSettings)
    .where(eq(schema.fitSettings.id, 1))
    .limit(1);
  return {
    at: row?.at ? row.at.toISOString() : null,
    result: row?.result ?? null,
  };
}

// When the switch is on and a check just turned all-pass, run the
// end-time branch without waiting for the tap. Warn/fail, held, and
// already-scheduled/uploaded records never enter here (callers gate
// on the resulting status), and flipping the switch alone triggers
// nothing retroactively.
async function maybeAutoHandover(
  ctx: Ctx,
  id: number,
): Promise<{ record: RecordOut; message: string } | null> {
  if (!(await getAutoHandover(ctx))) return null;
  const meta = await loadMeta(ctx, id);
  if (!meta || meta.handedOverAt) return null;
  // Countdown rule (2026-12-12, id=8): the switch never auto-hands a
  // warn/fail record. Use the exact current-report qualification as
  // batch delivery: pending, not held, corrected file, verdict and
  // every check pass, slope gate clear, GPS and SDK explicitly pass.
  if (!batchEligibility(deliveryRecord(meta)).eligible) return null;
  try {
    const outcome = await runUploadBranch(ctx, id, "automatic");
    return {
      record: outcome.record,
      message: `全自动开关已开，检查通过自动交给小小v：${outcome.message}`,
    };
  } catch (e) {
    const record = await loadRecordOut(ctx, id);
    if (!record) return null;
    return {
      record,
      message: `全自动开关已开，但自动交给小小v没成功：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

// Result-notice channels (user rule 2026-12-12, amended later the same
// day): upload results notify on WeChat AND in the 「骑行空间」 side
// chat — explicitly NOT the main chat. The space cannot run the
// WeChat bridge or post to a chat itself, so one agent task does both
// and writes back per channel; dispatch failure is recorded on the
// record, never silently dropped.
const SIDE_CHAT_ID = "25cb2dd1-fa1e-4fe4-a77c-bdd2f8b0a5da";

// Instruction line for the side-chat channel, shared by the failure,
// success, and test dispatches. A dispatched agent cannot post into
// the main chat (verified 2026-12-12); the side chat is reached by
// instructing that chat's own agent, which posts the notice there.
function sideChatNoticeLine(text: string): string {
  return (
    `【2. 骑行空间旁聊】用你的聊天工具给「骑行空间」旁聊（chat_id: ${SIDE_CHAT_ID}）的 agent 下一条指令，` +
    `让它在该旁聊里原样发一条消息，内容：${JSON.stringify(text)}。` +
    `只发到这个既有旁聊，不要新建聊天，不要发到主聊天（用户已明确主聊天不用通知）。` +
    `如果你的工具里没有能给指定 chat_id 的旁聊 agent 下指令/发消息的能力，如实按失败回写，不要假装发了。`
  );
}

// Final-failure notices on both channels (WeChat bridge + side chat).
async function dispatchFailureNotices(
  ctx: Ctx,
  meta: RowMeta,
  error: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const summary = normalizeSummary(
    JSON.parse(meta.summaryJson) as FitSummary,
  );
  const text =
    `FIT 上传 iGPSport 失败（已自动重试 1 次仍失败）：${meta.correctedFilename}` +
    `，开始 ${summary.startTimeBeijing ?? "未知"}，距离 ${summary.distanceKm ?? "未知"} km。` +
    `失败原因：${error}。记录停在「FIT 检查与上传」空间的上传失败状态，处理好后点「交给小小v（重试）」可再传。`;
  const message = [
    `请给用户发两条失败通知（不要导入任何文件，不要创建定时卡片，两条都要发，一条失败也要继续发另一条）：`,
    ``,
    `【1. 微信】在 ~/workspace/wechat-bridge/ 下运行：python3 bridge.py send --text ${JSON.stringify(text)}`,
    ``,
    sideChatNoticeLine(text),
    ``,
    `两条都处理完后，必须调用本空间的 reportWechatNotifyResult 动作回写：${noticeArgs(meta)}id=${meta.id}、success=<微信是否真发出>、sideChatSuccess=<骑行空间旁聊是否真发出>，失败的那条带上 error/sideChatError=<真实失败原因>。`,
  ].join("\n");
  let result: Awaited<ReturnType<typeof ctx.agent.spawnTask>>;
  try {
    result = await ctx.agent.spawnTask(message, {
      expectsAction: "reportWechatNotifyResult",
      dedupeKey: `igp-failure-notify-${meta.id}-v${meta.version}-${attemptOf(meta) ?? Date.now()}`,
    });
  } catch (e) {
    result = {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (!result.ok) {
    await db
      .update(schema.fitRecords)
      .set({
        wechatNotifyError: `微信通知派发失败：${result.error}`,
        failureSideChatNotifyError: `骑行空间旁聊通知派发失败：${result.error}`,
        updatedAt: new Date(),
      })
      .where(and(sameAttempt(meta),eq(schema.fitRecords.status,meta.status)));
    ctx.invalidateQueries();
  }
}

// Success notices on both channels, written back per channel via
// reportSuccessNotifyResult.
async function dispatchSuccessNotices(
  ctx: Ctx,
  meta: RowMeta,
  detailUrl: string | null,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const summary = normalizeSummary(
    JSON.parse(meta.summaryJson) as FitSummary,
  );
  const text =
    `FIT 已成功上传 iGPSport：${meta.correctedFilename}` +
    `，开始 ${summary.startTimeBeijing ?? "未知"}，距离 ${summary.distanceKm ?? "未知"} km` +
    `，均速 ${summary.avgSpeedKmh ?? "未知"} km/h。` +
    (detailUrl ? `详情：${detailUrl}` : "详情链接未回写，打开 iGPSport 查看。");
  const message = [
    `请给用户发两条成功通知（不要导入任何文件，不要创建定时卡片，两条都要发，一条失败也要继续发另一条）：`,
    ``,
    `【1. 微信】在 ~/workspace/wechat-bridge/ 下运行：python3 bridge.py send --text ${JSON.stringify(text)}`,
    ``,
    sideChatNoticeLine(text),
    ``,
    `两条都处理完后，必须调用本空间的 reportSuccessNotifyResult 动作回写：${noticeArgs(meta)}id=${meta.id}、wechatSuccess=<微信是否真发出>、sideChatSuccess=<骑行空间旁聊是否真发出>，失败的那条带上 wechatError/sideChatError=<真实失败原因>。`,
  ].join("\n");
  let result: Awaited<ReturnType<typeof ctx.agent.spawnTask>>;
  try {
    result = await ctx.agent.spawnTask(message, {
      expectsAction: "reportSuccessNotifyResult",
      dedupeKey: `igp-success-notify-${meta.id}-v${meta.version}-${attemptOf(meta) ?? Date.now()}`,
    });
  } catch (e) {
    result = {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (!result.ok) {
    await db
      .update(schema.fitRecords)
      .set({
        successWechatNotifyError: `成功通知派发失败：${result.error}`,
        sideChatNotifyError: `成功通知派发失败：${result.error}`,
        updatedAt: new Date(),
      })
      .where(and(sameAttempt(meta),eq(schema.fitRecords.status,"uploaded")));
    ctx.invalidateQueries();
  }
}

// Test round for both notice channels (user asked to verify the
// chain really works). Clearly labelled as a test; result written
// back via reportTestNotifyResult into fit_settings.
async function dispatchTestNotices(
  ctx: Ctx,
): Promise<{ dispatched: boolean; message: string }> {
  const db = ctx.db<typeof schema>();
  const text =
    "【测试】FIT 检查与上传：通知链路测试。这不是真实上传，只是验证微信和骑行空间旁聊两条通知都能收到。收到这条说明这条链路通了。";
  const message = [
    `请给用户发两条测试通知（不要导入任何文件，不要创建定时卡片，两条都要发，一条失败也要继续发另一条）：`,
    ``,
    `【1. 微信】在 ~/workspace/wechat-bridge/ 下运行：python3 bridge.py send --text ${JSON.stringify(text)}`,
    ``,
    sideChatNoticeLine(text),
    ``,
    `两条都处理完后，必须调用本空间的 reportTestNotifyResult 动作回写：wechatSuccess=<微信是否真发出>、sideChatSuccess=<骑行空间旁聊是否真发出>，失败的那条带上 wechatError/sideChatError=<真实失败原因>。`,
  ].join("\n");
  let result: Awaited<ReturnType<typeof ctx.agent.spawnTask>>;
  try {
    result = await ctx.agent.spawnTask(message, {
      expectsAction: "reportTestNotifyResult",
      dedupeKey: `igp-test-notify-${Date.now()}`,
    });
  } catch (e) {
    result = {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (!result.ok) {
    await db
      .insert(schema.fitSettings)
      .values({
        id: 1,
        lastTestNotifyAt: new Date(),
        lastTestNotifyResult: `测试通知派发失败：${result.error}`,
      })
      .onConflictDoUpdate({
        target: schema.fitSettings.id,
        set: {
          lastTestNotifyAt: new Date(),
          lastTestNotifyResult: `测试通知派发失败：${result.error}`,
        },
      });
    ctx.invalidateQueries();
    return {
      dispatched: false,
      message: `测试通知派发失败：${result.error}`,
    };
  }
  return {
    dispatched: true,
    message:
      "测试通知已派发：微信和骑行空间旁聊各一条（标明【测试】），发完结果会显示在这里。",
  };
}

export const Actions = {
  uploadFit: defineAction({
    description:
      "Upload one FIT file (base64): parse it, preserve file_id and all device_info messages exactly and report simulation markers without removing them, without ever modifying GPS position_lat/long or altitude (point-by-point hard gate against the original), run slope/plausibility checks with a repair plan, and if the file has no weather_conditions messages fetch Open-Meteo weather for the track GPS positions + activity times (archive ERA5 for historical dates, forecast for recent/future) and write it in as standard weather_conditions (existing weather untouched; fetch failure reported as not added, never faked, never blocking the queue alone), store original and corrected copies. Handover rule: uploading checks and corrects — when every check passes (verdict pass, official SDK pass, GPS hard gate pass, no slope gate) the record stops in pending_upload （待交付） until the user taps 「交给小小v」 (startUpload), UNLESS the auto-handover switch is on, in which case a check-pass record immediately runs the end-time branch (schedule at end+5min buffer or import now). Warn/fail records always stop in pending_confirm for user review, switch or not. High-confidence auto-repair (separate switch, default on): high-confidence repair items are applied automatically on upload and logged with average-speed evidence — speed repairs preserve total distance/timer/average speed by compensating in a subsequent segment, or downgrade to manual confirm when compensation is infeasible; medium items wait for the user's checkbox, low items are annotate-only with the reason stated (bounded true-coasting/long/unstable power runs and systematic grade disagreement also gain a medium opt-in fill the user may tick; the slope gate excludes true-coasting points, same caliber as the repair classification). The client auto-opens the record detail with its map after upload.",
    request: z.object({
      filename: z.string().trim().min(1).max(300),
      dataBase64: z.string().min(1).max(20_000_000),
    }),
    response: z.object({
      record: recordSchema,
      message: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const bytes = new Uint8Array(Buffer.from(args.dataBase64, "base64"));
      if (bytes.length === 0) throw new Error("文件内容为空");
      const analyzed = analyzeFit(bytes);
      let corrected = analyzed.corrected;
      let report: FitReport = analyzed.report;
      // High-confidence auto-repair (default on): applied right after
      // the check, before weather finalize, with average-speed
      // preservation. Medium items stay for the user's checkbox, low
      // items annotate-only, infeasible speed compensation downgrades
      // to manual confirm. Previous version kept for undo; everything
      // logged in repairLog with the avg-speed evidence numbers.
      let autoRepairNote: string | null = null;
      let previousData: Buffer | null = null;
      let previousFilename: string | null = null;
      let version = 1;
      const repairLog: RepairLog = [];
      const baseCorrectedName = args.filename;
      if (corrected && (await getAutoRepairHigh(ctx))) {
        // Allowlist + high + default-selected. applyRepairs repeats
        // this intersection in automatic mode, so a medium opt-in
        // such as power-coast-fill cannot be auto-applied even if a
        // caller or a future plan label gets it wrong.
        const highIds = selectHighConfidenceAutoRepairIds(
          analyzed.report.repairPlan,
        );
        if (highIds.length > 0) {
          try {
            const repaired = applyRepairs(corrected, highIds, {
              automaticHighConfidenceOnly: true,
              preserveAvgSpeed: true,
              allowDistanceChangeFallback: false,
            });
            const parts: string[] = [];
            if (repaired.applied.length > 0) {
              previousData = Buffer.from(corrected);
              previousFilename = baseCorrectedName;
              version = 2;
              corrected = repaired.bytes;
              report = repaired.report;
              parts.push(
                `高置信自动修复已应用（开关开）：${repaired.applied.map((a) => `${a.title} ${a.count} 处`).join("；")}。${repaired.avgEvidence}`,
              );
            }
            for (const d of repaired.downgraded) {
              parts.push(`${d.title}：${d.reason}`);
            }
            for (const r of repaired.rolledBack) {
              parts.push(`自动修复回滚：${r}`);
            }
            if (parts.length > 0) {
              autoRepairNote = parts.join(" ");
              repairLog.push({
                at: new Date().toISOString(),
                summary: autoRepairNote,
                applied: repaired.applied,
                source: "auto-high",
              });
            }
          } catch (e) {
            autoRepairNote = `高置信自动修复未应用（${e instanceof Error ? e.message : String(e)}），文件保持检查后原样，可在修复计划里手动勾选。`;
            repairLog.push({
              at: new Date().toISOString(),
              summary: autoRepairNote,
              applied: [],
              source: "auto-high",
            });
          }
        }
      }
      if (corrected) {
        const finalized = await finalizeWithWeather(report, corrected, bytes);
        corrected = finalized.bytes;
        report = finalized.report;
      } else {
        report = analyzeWithSdk(analyzed.report, corrected, bytes);
      }
      const needsConfirm =
        report.slopeGate || report.verdict !== "pass" || !corrected;
      const db = ctx.db<typeof schema>();
      const correctedFilename =
        version > 1
          ? `${baseCorrectedName.replace(/\.fit$/i, "")}_v${version}.fit`
          : baseCorrectedName;
      const [inserted] = await db
        .insert(schema.fitRecords)
        .values({
          originalFilename: args.filename,
          correctedFilename,
          originalData: Buffer.from(bytes),
          correctedData: corrected ? Buffer.from(corrected) : null,
          previousData,
          previousFilename,
          version,
          repairLogJson: JSON.stringify(repairLog),
          fileSize: bytes.length,
          verdict: report.verdict,
          status: needsConfirm ? "pending_confirm" : "pending_upload",
          held: false,
          slopeGate: report.slopeGate,
          summaryJson: JSON.stringify(report.summary),
          reportJson: JSON.stringify(report),
        })
        .returning({ id: schema.fitRecords.id });
      if (!inserted) throw new Error("保存记录失败");
      ctx.invalidateQueries();
      // Handover rule: pass -> 待交付 (pending_upload), warn/fail ->
      // 待我确认. With the auto-handover switch on, a check-pass
      // record runs the end-time branch right away; otherwise
      // scheduling/import waits for 「交给小小v」.
      const auto = needsConfirm
        ? null
        : await maybeAutoHandover(ctx, inserted.id);
      if (auto)
        return {
          record: auto.record,
          message: [autoRepairNote, auto.message].filter(Boolean).join(" "),
        };
      const record = await loadRecordOut(ctx, inserted.id);
      if (!record) throw new Error("保存记录失败");
      return { record, message: autoRepairNote };
    },
  }),

  getQueueSnapshot: defineAction({
    description: "Read queue revisions for the latest 100 records without FIT data or reports.",
    request: z.object({}),
    response: z.object({
      serverNow: z.number(), truncated: z.boolean(),
      records: z.array(recordSchema.pick({
        id: true, status: true, updatedAt: true, scheduledUploadAt: true, scheduleState: true,
      })),
    }),
    async handler(ctx) {
      const { id, status, updatedAt, scheduledUploadAt, scheduleState } = schema.fitRecords;
      const rows = await ctx.db<typeof schema>()
        .select({ id, status, updatedAt, scheduledUploadAt, scheduleState })
        .from(schema.fitRecords).orderBy(desc(id)).limit(101);
      return {
        serverNow: Date.now(),
        truncated: rows.length > 100,
        records: rows.slice(0,100).map(r => ({
          ...r, updatedAt: r.updatedAt.toISOString(),
          scheduledUploadAt: r.scheduledUploadAt?.toISOString() ?? null,
        })),
      };
    },
  }),

  listRecords: defineAction({
    description:
      "List FIT records newest first with compact card, trend and queue data. Use getRecordDetail for full evidence.",
    request: z.object({
      limit: z.number().int().positive().max(200).default(100),
    }),
    response: z.object({
      records: z.array(listRecordSchema),
      autoHandover: z.boolean(),
      autoRepairHigh: z.boolean(),
      lastTestNotifyAt: z.string().nullable(),
      lastTestNotifyResult: z.string().nullable(),
      counts: z.object({
        pendingConfirm: z.number(),
        pendingUpload: z.number(),
        scheduled: z.number(),
        uploading: z.number(),
        uploaded: z.number(),
        uploadFailed: z.number(),
        cancelled: z.number(),
      }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          ...metaColumns,
          hasCorrected: sql<number>`${schema.fitRecords.correctedData} IS NOT NULL`,
        })
        .from(schema.fitRecords)
        .orderBy(desc(schema.fitRecords.id))
        .limit(args.limit);
      const all = await db
        .select({
          id: schema.fitRecords.id,
          status: schema.fitRecords.status,
          summaryJson: schema.fitRecords.summaryJson,
        })
        .from(schema.fitRecords);
      const counts = {
        pendingConfirm: all.filter((r) => r.status === "pending_confirm").length,
        pendingUpload: all.filter((r) => r.status === "pending_upload").length,
        scheduled: all.filter((r) => r.status === "scheduled").length,
        uploading: all.filter((r) => r.status === "uploading").length,
        uploaded: all.filter((r) => r.status === "uploaded").length,
        uploadFailed: all.filter((r) => r.status === "upload_failed").length,
        cancelled: all.filter((r) => r.status === "cancelled").length,
      };
      const summaries = all.map((r) => ({
        id: r.id,
        summary: JSON.parse(r.summaryJson) as FitSummary,
      }));
      const records = [];
      for (const row of rows) {
        const raw = JSON.parse(row.reportJson) as Partial<FitReport>;
        // Current reports need neither FIT blob. Retain the read-only legacy
        // refresh and original-vs-corrected GPS comparison when required.
        const needsFiles = row.hasCorrected && (legacyReport(raw) ||
          raw.repairPlanVersion !== REPAIR_PLAN_VERSION || !raw.gpsCheck);
        const meta = needsFiles ? await loadMeta(ctx, row.id) : {
          ...row, hasCorrected: !!row.hasCorrected, originalData:null, correctedData:null,
        };
        if (!meta) continue;
        records.push(listRecord(toRecordOut({
          ...meta,
          duplicateOfId: duplicateOf(meta.id, JSON.parse(meta.summaryJson) as FitSummary, summaries),
        }, needsFiles ? undefined : raw)));
      }
      const testNotify = await getTestNotifyState(ctx);
      return {
        records,
        counts,
        autoHandover: await getAutoHandover(ctx),
        autoRepairHigh: await getAutoRepairHigh(ctx),
        lastTestNotifyAt: testNotify.at,
        lastTestNotifyResult: testNotify.result,
      };
    },
  }),

  setAutoHandover: defineAction({
    description:
      "Set the 全自动 (auto-handover) switch, default off. Off: check-pass records stop in 待交付 until the user taps 「交给小小v」. On: newly uploaded / repaired / rechecked records whose checks all pass automatically run the end-time branch (schedule at activity end + 5 minute buffer, or import immediately when that has passed) with no tap needed. Warn/fail records always stop in 待我确认 for user review either way. Flipping the switch never retroactively schedules or imports existing stock records.",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ autoHandover: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.fitSettings)
        .values({ id: 1, autoHandover: args.enabled })
        .onConflictDoUpdate({
          target: schema.fitSettings.id,
          set: { autoHandover: args.enabled },
        });
      ctx.invalidateQueries();
      return { autoHandover: args.enabled };
    },
  }),

  setAutoRepairHigh: defineAction({
    description:
      "Set the 高置信自动修复 (high-confidence auto-repair) switch, default ON. On: newly uploaded records have their high-confidence repair items applied automatically right after the check, logged in the repair log with average-speed evidence (speed repairs preserve total distance/timer/average speed via subsequent-segment compensation, or downgrade to manual confirm when compensation is infeasible); medium items still wait for the user's checkbox (including opt-in fills for annotate-only power/grade items) and low items stay annotate-only with reasons. Off: no repair is applied on upload; the user ticks items in the repair plan. Flipping the switch never retroactively repairs existing stock records.",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ autoRepairHigh: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.fitSettings)
        .values({ id: 1, autoRepairHigh: args.enabled })
        .onConflictDoUpdate({
          target: schema.fitSettings.id,
          set: { autoRepairHigh: args.enabled },
        });
      ctx.invalidateQueries();
      return { autoRepairHigh: args.enabled };
    },
  }),

  batchStartUpload: defineAction({
    description:
      "Batch handover for an explicit record ID set only: ids is required, an empty array executes zero records, and the action never falls back to every pending_upload row. The server re-reads each ID and revalidates pending_upload, not held, corrected file present, current verdict pass, every current check pass, no slope gate, and fresh GPS/Garmin SDK explicit pass; warning/failure records are skipped even with a historical handedOverAt and remain available for individual manual confirmation. Each eligible record runs the same end-time branch as 「交给小小v」. Results distinguish scheduled, dispatched, waiting for redispatch, and not handed over; dispatched is never reported as already imported.",
    request: z.object({
      ids: z.array(z.number().int().positive()).max(100),
    }),
    response: z.object({
      results: z.array(
        z.object({
          id: z.number(),
          ok: z.boolean(),
          mode: z.string().nullable(),
          stage: z.enum([
            "scheduled",
            "dispatched",
            "waiting_redispatch",
            "not_handed_over",
          ]),
          message: z.string(),
        }),
      ),
      summary: z.object({
        requested: z.number(),
        scheduled: z.number(),
        dispatched: z.number(),
        waitingRedispatch: z.number(),
        notHandedOver: z.number(),
      }),
      outcome: z.enum([
        "empty",
        "all_success",
        "partial_failure",
        "all_failure",
      ]),
      message: z.string(),
    }),
    async handler(ctx, args) {
      return executeBatchHandover(args.ids, {
        load: async (id) => {
          const meta = await loadMeta(ctx, id);
          return meta ? currentBatchCandidate(meta, "batch") : null;
        },
        run: (id) => runUploadBranch(ctx, id, "batch"),
      });
    },
  }),

  sendTestNotifications: defineAction({
    description:
      "Send one clearly-labelled test notification on BOTH result-notice channels (WeChat via the existing bridge + the 骑行空间 side chat, never the main chat) to verify the chain really works. The dispatched agent writes the real per-channel outcome back via reportTestNotifyResult, shown in the space. Imports nothing and creates no schedule.",
    request: z.object({}),
    response: z.object({
      dispatched: z.boolean(),
      message: z.string(),
    }),
    async handler(ctx) {
      return dispatchTestNotices(ctx);
    },
  }),

  reportTestNotifyResult: defineAction({
    description:
      "For the assistant: write back whether the test notifications actually went out on each channel (WeChat bridge + 骑行空间 side chat). Stored as the last test result shown in the space.",
    request: z.object({
      wechatSuccess: z.boolean(),
      sideChatSuccess: z.boolean(),
      wechatError: z.string().trim().max(1000).optional(),
      sideChatError: z.string().trim().max(1000).optional(),
    }),
    response: z.object({ result: z.string() }),
    async handler(ctx, args) {
      const result =
        `微信${args.wechatSuccess ? "已发出 ✓" : `发送失败（${args.wechatError ?? "未注明原因"}）`}；` +
        `骑行空间旁聊${args.sideChatSuccess ? "已发出 ✓" : `发送失败（${args.sideChatError ?? "未注明原因"}）`}`;
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.fitSettings)
        .values({
          id: 1,
          lastTestNotifyAt: new Date(),
          lastTestNotifyResult: result,
        })
        .onConflictDoUpdate({
          target: schema.fitSettings.id,
          set: {
            lastTestNotifyAt: new Date(),
            lastTestNotifyResult: result,
          },
        });
      ctx.invalidateQueries();
      return { result };
    },
  }),

  confirmUpload: defineAction({
    description:
      "User confirmed a warn/fail record (e.g. slope warning) is fine and handed it over — the agent-side equivalent of tapping 「交给小小v」 on a pending_confirm record: run the end-time branch (end passed imports into iGPSport now, end in the future schedules a one-time cron at the end instant in Beijing time). Blocked outright if the GPS track differs from the original file. A record already in pending_upload （待交付） is returned unchanged and NOT handed over: only the user tapping 「交给小小v」 in the space (startUpload) hands a check-pass record over, and stock records are never retroactively triggered.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      record: recordSchema,
      message: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) throw new Error("记录不存在");
      if (meta.status === "cancelled")
        throw new Error("这条已取消，先恢复再交给小小v");
      if (meta.status === "scheduled" && meta.handedOverAt)
        throw new Error(
          `这条已交给小小v，已定时：活动北京时间 ${meta.scheduleBeijingEnd ?? ""} 结束，缓冲 5 分钟后自动上传，不用再确认`,
        );
      // Scheduled on paper but never handed over: not a real schedule
      // (countdown rule) — fall through so this confirm stamps the
      // handover and runs the branch for real.
      if (!meta.hasCorrected) throw new Error("这条记录没有可上传的修正版文件");
      await enforceGpsGate(ctx, meta);
      await enforceSdkGate(ctx, meta);
      if (meta.status === "pending_upload") {
        const record = await loadRecordOut(ctx, args.id);
        if (!record) throw new Error("更新失败");
        return { record, message: null };
      }
      const outcome = await runUploadBranch(ctx, args.id, "manual");
      return { record: outcome.record, message: outcome.message };
    },
  }),

  holdUpload: defineAction({
    description:
      "User chose 先不传: keep the record out of the iGPSport upload queue (pending_confirm, marked held) and revoke any handover (handedOverAt cleared, schedule cancelled) until they tap 「交给小小v」 later.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ record: recordSchema }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) throw new Error("记录不存在");
      if (meta.status === "uploading")
        throw new Error("这条正在上传 iGPSport，不能暂缓；等上传出结果再说");
      if (meta.status === "uploaded")
        throw new Error("这条已经上传 iGPSport");
      if (meta.status === "cancelled")
        throw new Error("这条已取消，先恢复再操作");
      const db = ctx.db<typeof schema>();
      const changed = await db
        .update(schema.fitRecords)
        .set({
          status: "pending_confirm",
          held: true,
          // Holding a scheduled record cancels its schedule; the cron
          // job may still fire but beginScheduledUpload will refuse.
          // It also revokes the handover: handing over again takes a
          // fresh tap on 「交给小小v」. Every schedule field is cleared
          // so no countdown can render for a held record.
          ...clearedScheduleFields,
          scheduleError: null,
          updatedAt: new Date(),
        })
        .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
      if (!changed.length) throw new RecordChanged();
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      if (!record) throw new Error("记录不存在");
      return { record };
    },
  }),

  cancelRecord: defineAction({
    description:
      "User tapped 取消: move a not-yet-uploaded record out of the pending counts into 已取消 (restorable), cancelling any schedule and revoking the handover. Uploading or already-uploaded records cannot be cancelled.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ record: recordSchema }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) throw new Error("记录不存在");
      if (meta.status === "cancelled") throw new Error("这条已经取消了");
      if (meta.status === "uploaded")
        throw new Error("这条已经上传 iGPSport，不能取消");
      if (meta.status === "uploading")
        throw new Error("这条正在上传 iGPSport，等上传出结果后再取消");
      const db = ctx.db<typeof schema>();
      const changed = await db
        .update(schema.fitRecords)
        .set({
          status: "cancelled",
          statusBeforeCancel: meta.status,
          cancelledAt: new Date(),
          // Cancelling a scheduled record cancels its schedule; the
          // cron job may still fire but beginScheduledUpload refuses.
          // The handover is revoked too (restoring to a still-future
          // schedule re-stamps it; restoring to 待交付 needs a fresh tap).
          scheduleState: null,
          handedOverAt: null,
          updatedAt: new Date(),
        })
        .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
      if (!changed.length) throw new RecordChanged();
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      if (!record) throw new Error("记录不存在");
      return { record };
    },
  }),

  restoreRecord: defineAction({
    description:
      "Restore a cancelled record back to the status it had before cancellation.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ record: recordSchema }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) throw new Error("记录不存在");
      if (meta.status !== "cancelled") throw new Error("这条没有取消，不用恢复");
      const back =
        meta.statusBeforeCancel && meta.statusBeforeCancel !== "cancelled"
          ? meta.statusBeforeCancel
          : "pending_confirm";
      // Restoring a record cancelled while scheduled: back to 已定时
      // only if the end instant is still future (its cron job was never
      // deleted, just refused while cancelled) and the handover stamp is
      // restored with it; if the time has passed it returns to 待交付
      // and the user taps 「交给小小v」 for immediate import.
      const scheduleStillFuture =
        back === "scheduled" &&
        meta.scheduledUploadAt !== null &&
        meta.scheduledUploadAt.getTime() > Date.now();
      const db = ctx.db<typeof schema>();
      const changed = await db
        .update(schema.fitRecords)
        .set({
          status:
            back === "uploading"
              ? "pending_upload"
              : back === "scheduled" && !scheduleStillFuture
                ? "pending_upload"
                : back,
          statusBeforeCancel: null,
          cancelledAt: null,
          ...(back === "scheduled"
            ? scheduleStillFuture
              ? {
                  scheduleState: meta.scheduleCronId
                    ? ("created" as const)
                    : ("creating" as const),
                  scheduleError: null,
                  handedOverAt: new Date(),
                }
              : {
                  ...clearedScheduleFields,
                  scheduleError:
                    "原定时间已过，定时已取消；点「交给小小v」直接传 iGPSport。",
                }
            : {}),
          updatedAt: new Date(),
        })
        .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
      if (!changed.length) throw new RecordChanged();
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      if (!record) throw new Error("记录不存在");
      return { record };
    },
  }),

  getMeterDetail: defineAction({
    description:
      "Per-metre rows for one kilometre of a record (altitude, recorded vs altitude-derived grade, speed, power, HR, cadence, problem flags), computed on demand so the whole metre series never ships to the phone at once.",
    request: z.object({
      id: z.number().int().positive(),
      km: z.number().int().min(0).max(1000),
    }),
    response: z.object({
      km: z.number(),
      smoothingNote: z.string(),
      rows: z.array(
        z.object({
          meter: z.number(),
          altitude: z.number().nullable(),
          recordedGrade: z.number().nullable(),
          derivedGrade: z.number().nullable(),
          diff: z.number().nullable(),
          speedKmh: z.number().nullable(),
          power: z.number().nullable(),
          hr: z.number().nullable(),
          cadence: z.number().nullable(),
          problems: z.array(z.string()),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({ correctedData: schema.fitRecords.correctedData })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      if (!row.correctedData) throw new Error("这条记录没有可逐米检查的文件");
      return getMeterRows(new Uint8Array(row.correctedData), args.km);
    },
  }),

  deleteRecord: defineAction({
    description: "Delete a FIT record and its stored original and corrected files.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const deleted = await db
        .delete(schema.fitRecords)
        .where(and(eq(schema.fitRecords.id,args.id),ne(schema.fitRecords.status,"uploading")))
        .returning({id:schema.fitRecords.id});
      if (!deleted.length && await loadMeta(ctx,args.id))
        throw new Error("导入中，不能删除。请等待导入结果。");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  repairRecord: defineAction({
    description:
      "If result is null, no changes were saved. Only after explicit user approval of the preview may you repeat the same selection with distanceConfirmation and expectedUpdatedAt. Apply the record's repair plan in the space (selectedIds are the items the user ticked under 「修复问题」): interpolate uphill zero-power gaps (short high-confidence, 6-15s medium, plus medium opt-in fills for true-coasting/long/unstable runs the user explicitly ticks), replace grade spikes with altitude-derived grade (including the medium opt-in for systematic disagreement), fix single-point HR spikes, recompute CRC and session/lap summaries, re-run all checks, keep the previous version for undo, and re-queue or re-hold by the graded slope gate. Handover rule: a repair that turns every check pass returns to 待交付 (pending_upload) and waits for 「交给小小v」, unless the auto-handover switch is on (then it runs the end-time branch automatically); warn/fail always stops in 待我确认 (pending_confirm) for review, switch or not, with all schedule fields and any handover stamp cleared so no countdown shows before the user's tap (a record already handed over and scheduled keeps its schedule, rebuilt if the end instant moved). GPS position_lat/long and altitude are never modified; the repaired file is compared point by point against the original upload and any mismatch fails the verdict and holds the record out of the upload queue.",
    request: z.object({
      id: z.number().int().positive(),
      distanceConfirmation: z.string().optional(),
      expectedUpdatedAt: z.string().optional(),
      selectedIds: z.array(z.string()).max(20).optional(),
    }),
    response: z.object({
      record: recordSchema,
      message: z.string().nullable(),
      distanceConfirmation: z.string().optional(),
      result: z.object({
        applied: z.array(appliedRepairSchema),
        rolledBack: z.array(z.string()),
        beforeVerdict: checkStatusSchema,
        afterVerdict: checkStatusSchema,
        beforeFixableCount: z.number(),
        afterFixableCount: z.number(),
        beforeGate: z.boolean(),
        afterGate: z.boolean(),
        beforeOver5Meters: z.number().nullable(),
        afterOver5Meters: z.number().nullable(),
        beforeMetrics: z.object({
          problemMeters: z.number().nullable(),
          over5Meters: z.number().nullable(),
          uphillZeroPowerMeters: z.number().nullable(),
          hrJumpCount: z.number(),
          pauseNonZeroCount: z.number(),
          startJumpCount: z.number(),
        }),
        afterMetrics: z.object({
          problemMeters: z.number().nullable(),
          over5Meters: z.number().nullable(),
          uphillZeroPowerMeters: z.number().nullable(),
          hrJumpCount: z.number(),
          pauseNonZeroCount: z.number(),
          startJumpCount: z.number(),
        }),
        notFixed: z.array(
          z.object({ title: z.string(), reason: z.string() }),
        ),
        avgEvidence: z.string(),
        avgSpeedBeforeKmh: z.number().nullable(),
        avgSpeedAfterKmh: z.number().nullable(),
        distanceBeforeKm: z.number().nullable(),
        distanceAfterKm: z.number().nullable(),
        downgraded: z.array(
          z.object({ id: z.string(), title: z.string(), reason: z.string() }),
        ),
        version: z.number(),
      }).nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          id: schema.fitRecords.id, updatedAt: schema.fitRecords.updatedAt,
          uploadTaskId: schema.fitRecords.uploadTaskId,
          originalData: schema.fitRecords.originalData,
          correctedData: schema.fitRecords.correctedData,
          correctedFilename: schema.fitRecords.correctedFilename,
          status: schema.fitRecords.status,
          held: schema.fitRecords.held,
          version: schema.fitRecords.version,
          repairLogJson: schema.fitRecords.repairLogJson,
          reportJson: schema.fitRecords.reportJson,
          scheduledUploadAt: schema.fitRecords.scheduledUploadAt,
          scheduleCronId: schema.fitRecords.scheduleCronId,
          scheduleTimezone: schema.fitRecords.scheduleTimezone,
          handedOverAt: schema.fitRecords.handedOverAt,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      if (row.status === "uploaded")
        throw new Error("这条已经上传 iGPSport，不能再改本地文件；如需修改请先在 iGPSport 删除后重新上传");
      if (row.status === "uploading")
        throw new Error("这条正在上传 iGPSport，等上传出结果后再修复");
      if (row.status === "cancelled")
        throw new Error("这条已取消，先恢复再修复");
      if (!row.correctedData) throw new Error("这条记录没有可修复的修正版文件");
      if (args.selectedIds && args.selectedIds.length === 0)
        throw new Error("没有勾选任何修复项，请至少勾选一项再修复");
      if (args.expectedUpdatedAt && row.updatedAt.toISOString() !== args.expectedUpdatedAt)
        throw new RecordChanged();
      let fallback = false;
      const beforeReport = analyzeFit(new Uint8Array(row.correctedData)).report;
      const repaired = applyRepairs(
        new Uint8Array(row.correctedData),
        args.selectedIds,
        {
          // Manual repair: preserve average speed via subsequent
          // compensation when feasible; the user ticked the item, so
          // infeasible compensation may fall back to the legacy
          // distance-reducing repair with the change stated.
          preserveAvgSpeed: true,
          allowDistanceChangeFallback: true,
          onDistanceFallback: () => { fallback = true; },
        },
      );
      const { applied, rolledBack } = repaired;
      if (applied.length === 0) {
        // Idempotency: re-tapping repair with already-applied (or
        // rolled-back / downgraded-only) items must not mint a new
        // version or log entry — nothing changed, say so.
        const reasons = [
          ...rolledBack,
          ...repaired.downgraded.map((d) => `${d.title}：${d.reason}`),
        ];
        throw new Error(
          reasons.length > 0
            ? `这次没有实际修复任何项（${reasons.join("；")}），文件和状态都没变。`
            : "勾选的修复项已经修过了或当前不存在，这次没有实际修复，文件和状态都没变。",
        );
      }
      // Preview the actual candidate in memory before any weather fetch or write.
      if (fallback || repaired.distanceBeforeKm !== repaired.distanceAfterKm ||
          repaired.avgSpeedBeforeKmh !== repaired.avgSpeedAfterKmh) {
        const digestPrefix = new TextEncoder().encode(
          JSON.stringify([args.id,row.updatedAt,row.version,args.selectedIds]),
        );
        const digestInput = new Uint8Array(
          digestPrefix.length + repaired.bytes.length,
        );
        digestInput.set(digestPrefix);
        digestInput.set(repaired.bytes, digestPrefix.length);
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", digestInput)),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
        if (args.distanceConfirmation !== digest) {
          const current = await loadRecordOut(ctx,args.id);
          if (!current || current.updatedAt !== row.updatedAt.toISOString()) throw new RecordChanged();
          return { record: current, result:null, distanceConfirmation:digest,
            message: `补偿可能不足，继续可能改变总距离和均速。预计距离 ${repaired.distanceBeforeKm ?? "未知"} → ${repaired.distanceAfterKm ?? "未知"} km，均速 ${repaired.avgSpeedBeforeKmh ?? "未知"} → ${repaired.avgSpeedAfterKmh ?? "未知"} km/h（显示值有舍入）。尚未写入。` };
        }
      }
      const finalized = await finalizeWithWeather(
        repaired.report,
        repaired.bytes,
        new Uint8Array(row.originalData),
      );
      const bytes = finalized.bytes;
      const report = preserveCorrectionHistory(finalized.report, row.reportJson);
      const appliedIds = new Set(applied.map((a) => a.id));
      const notFixed = [
        ...report.repairPlan
          .filter((i) => !i.fixable)
          .map((i) => ({
            title: i.title,
            reason: "只标注不自动修，原因见修复计划该项说明（有界的功率/坡度项另有中置信可选修复，勾选后才修）",
          })),
        ...beforeReport.repairPlan
          .filter(
            (i) =>
              i.fixable &&
              i.confidence === "medium" &&
              !(args.selectedIds ?? []).includes(i.id) &&
              !appliedIds.has(i.id),
          )
          .map((i) => ({
            title: i.title,
            reason: "中置信项默认不勾选，这次没有勾选，所以没修",
          })),
        ...rolledBack.map((r) => ({ title: "回滚", reason: r })),
        ...repaired.downgraded.map((d) => ({
          title: d.title,
          reason: d.reason,
        })),
      ];
      const newVersion = row.version + 1;
      const baseName = row.correctedFilename
        .replace(/_v\d+\.fit$/i, "")
        .replace(/\.fit$/i, "")
        .replace(/(_real)(_real)+$/i, "$1");
      const log = parseRepairLog(row.repairLogJson);
      log.push({
        at: new Date().toISOString(),
        summary:
          applied.map((a) => `${a.title} ${a.count} 处`).join("；") +
          `。${repaired.avgEvidence}`,
        applied,
        source: "manual",
      });
      // Countdown rule (2026-12-12, id=8): only a record already
      // handed over AND scheduled keeps its schedule across a repair
      // (reconcile below restores/rebuilds it). Every other record —
      // warn/fail stopping in pending_confirm, or pass stopping in
      // pending_upload — has all schedule fields and any handover
      // stamp cleared in this same update, so no countdown can show
      // before the user taps 「交给小小v」 (auto-handover switch or
      // not; the switch only auto-hands an all-pass record below).
      const schedule = await scheduleAfterEdit(row,bytes);
      const saved = await db
        .update(schema.fitRecords)
        .set({
          previousData: row.correctedData,
          previousFilename: row.correctedFilename,
          correctedData: Buffer.from(bytes),
          correctedFilename: `${baseName}_v${newVersion}.fit`,
          verdict: report.verdict,
          slopeGate: report.slopeGate,
          summaryJson: JSON.stringify(report.summary),
          reportJson: JSON.stringify(report),
          status: statusForReport(report, row.held),
          uploadError: null,
          ...schedule,
          version: newVersion,
          repairLogJson: JSON.stringify(log),
          updatedAt: new Date(Math.max(Date.now(),row.updatedAt.getTime()+1)),
        })
        .where(sameRevision(row)).returning({id:schema.fitRecords.id});
      if (!saved.length) throw new RecordChanged();
      ctx.invalidateQueries();
      // Handover rule: pass -> 待交付 and wait for the tap, unless the
      // auto-handover switch is on (already-scheduled records keep
      // their schedule via reconcile above and are not re-triggered).
      const auto = await maybeAutoHandover(ctx, args.id);
      const record = auto?.record ?? (await loadRecordOut(ctx, args.id));
      if (!record) throw new Error("修复后读取记录失败");
      return {
        record,
        message: auto?.message ?? null,
        result: {
          applied,
          rolledBack,
          beforeVerdict: beforeReport.verdict,
          afterVerdict: report.verdict,
          beforeFixableCount: fixableCount(beforeReport),
          afterFixableCount: fixableCount(report),
          beforeGate: beforeReport.slopeGate,
          afterGate: report.slopeGate,
          beforeOver5Meters: beforeReport.meterSummary?.over5Meters ?? null,
          afterOver5Meters: report.meterSummary?.over5Meters ?? null,
          beforeMetrics: beforeReport.metrics,
          afterMetrics: report.metrics,
          notFixed,
          avgEvidence: repaired.avgEvidence,
          avgSpeedBeforeKmh: repaired.avgSpeedBeforeKmh,
          avgSpeedAfterKmh: repaired.avgSpeedAfterKmh,
          distanceBeforeKm: repaired.distanceBeforeKm,
          distanceAfterKm: repaired.distanceAfterKm,
          downgraded: repaired.downgraded,
          version: newVersion,
        },
      };
    },
  }),

  undoRepair: defineAction({
    description:
      "Undo the last in-space repair: restore the previous corrected version, re-run all checks including the point-by-point GPS-vs-original hard gate, and re-queue or re-hold by the graded slope gate. Handover rule: turning pass returns to 待交付 and waits for 「交给小小v」, unless the auto-handover switch is on; warn/fail always stops for review. The repair log keeps the history.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      record: recordSchema,
      message: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          id: schema.fitRecords.id, updatedAt: schema.fitRecords.updatedAt,
          uploadTaskId: schema.fitRecords.uploadTaskId,
          originalData: schema.fitRecords.originalData,
          previousData: schema.fitRecords.previousData,
          previousFilename: schema.fitRecords.previousFilename,
          correctedFilename: schema.fitRecords.correctedFilename,
          status: schema.fitRecords.status,
          held: schema.fitRecords.held,
          version: schema.fitRecords.version,
          repairLogJson: schema.fitRecords.repairLogJson,
          reportJson: schema.fitRecords.reportJson,
          scheduledUploadAt: schema.fitRecords.scheduledUploadAt,
          scheduleCronId: schema.fitRecords.scheduleCronId,
          scheduleTimezone: schema.fitRecords.scheduleTimezone,
          handedOverAt: schema.fitRecords.handedOverAt,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      if (row.status === "uploaded")
        throw new Error("这条已经上传 iGPSport，不能撤销本地修复");
      if (row.status === "uploading")
        throw new Error("这条正在上传 iGPSport，等上传出结果后再撤销修复");
      if (row.status === "cancelled")
        throw new Error("这条已取消，先恢复再撤销修复");
      if (!row.previousData) throw new Error("没有可撤销的上一版");
      const undone = analyzeFit(new Uint8Array(row.previousData));
      const corrected = undone.corrected;
      const restoredBytes = corrected ?? new Uint8Array(row.previousData);
      const weatherInfo =
        existingWeatherInfo(restoredBytes) ??
        notAddedWeatherInfo(
          "撤销修复回到上一版，该版没有天气数据；点「重新检查」可按轨迹位置补天气",
        );
      const report = preserveCorrectionHistory(
        withGpsIntegrityCheck(
          analyzeWithSdk(
            withWeatherCheck(undone.report, weatherInfo),
            corrected,
            new Uint8Array(row.previousData),
          ),
          new Uint8Array(row.originalData),
          restoredBytes,
        ),
        row.reportJson,
      );
      const log = parseRepairLog(row.repairLogJson);
      log.push({
        at: new Date().toISOString(),
        summary: "撤销修复，回到上一版",
        applied: [],
        source: "undo",
      });
      // Countdown rule: same as repairRecord — only an already
      // handed-over-and-scheduled record keeps its schedule.
      const schedule = await scheduleAfterEdit(row,restoredBytes);
      const saved = await db
        .update(schema.fitRecords)
        .set({
          correctedData: corrected
            ? Buffer.from(corrected)
            : row.previousData,
          correctedFilename: row.previousFilename ?? row.correctedFilename,
          previousData: null,
          previousFilename: null,
          verdict: report.verdict,
          slopeGate: report.slopeGate,
          summaryJson: JSON.stringify(report.summary),
          reportJson: JSON.stringify(report),
          status: statusForReport(report, row.held),
          uploadError: null,
          ...schedule,
          version: Math.max(1, row.version - 1),
          repairLogJson: JSON.stringify(log),
          updatedAt: new Date(Math.max(Date.now(),row.updatedAt.getTime()+1)),
        })
        .where(sameRevision(row)).returning({id:schema.fitRecords.id});
      if (!saved.length) throw new RecordChanged();
      ctx.invalidateQueries();
      const auto = await maybeAutoHandover(ctx, args.id);
      const record = auto?.record ?? (await loadRecordOut(ctx, args.id));
      if (!record) throw new Error("撤销后读取记录失败");
      return { record, message: auto?.message ?? null };
    },
  }),

  recheckRecord: defineAction({
    description:
      "Re-run all checks and rebuild the repair plan for the record's current corrected file (e.g. after rule updates), preserving existing device information and source markers, adding Open-Meteo weather_conditions from the GPS track when the file has none (existing weather untouched, future activities use forecast data and say so), and storing the corrected bytes back for not-yet-uploaded records (already-uploaded or uploading files are never rewritten), including the point-by-point GPS-vs-original hard gate and updating the stored report/verdict only: queue status, handedOverAt, and any scheduled trigger are preserved exactly, and recheck never auto-hands-over or creates an upload schedule.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      record: recordSchema,
      message: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          version: schema.fitRecords.version,
          id: schema.fitRecords.id, updatedAt: schema.fitRecords.updatedAt,
          uploadTaskId: schema.fitRecords.uploadTaskId,
          originalData: schema.fitRecords.originalData,
          correctedData: schema.fitRecords.correctedData,
          correctedFilename: schema.fitRecords.correctedFilename,
          status: schema.fitRecords.status,
          held: schema.fitRecords.held,
          reportJson: schema.fitRecords.reportJson,
          scheduledUploadAt: schema.fitRecords.scheduledUploadAt,
          scheduleCronId: schema.fitRecords.scheduleCronId,
          scheduleTimezone: schema.fitRecords.scheduleTimezone,
          handedOverAt: schema.fitRecords.handedOverAt,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      if (!row.correctedData) throw new Error("这条记录没有可检查的修正版文件");
      const rechecked = analyzeFit(new Uint8Array(row.correctedData));
      // Preserve device fields on every version. Weather may be added
      // only to files not already uploaded or in flight.
      const rewriteFile =
        row.status !== "uploaded" && row.status !== "uploading";
      let storedBytes =
        rewriteFile && rechecked.corrected
          ? rechecked.corrected
          : new Uint8Array(row.correctedData);
      let report: FitReport;
      if (rewriteFile && rechecked.corrected) {
        const finalized = await finalizeWithWeather(
          rechecked.report,
          storedBytes,
          new Uint8Array(row.originalData),
        );
        storedBytes = finalized.bytes;
        report = finalized.report;
      } else {
        // Already uploaded / uploading: never rewrite the file or fetch
        // weather for it; only surface weather already inside it.
        const existing = existingWeatherInfo(storedBytes);
        const base = existing
          ? withWeatherCheck(rechecked.report, existing)
          : rechecked.report;
        report = withGpsIntegrityCheck(
          analyzeWithSdk(base, storedBytes, storedBytes),
          new Uint8Array(row.originalData),
          storedBytes,
        );
      }
      report = preserveCorrectionHistory(report, row.reportJson);
      // Stock-record safety (2026-12-12 v4): refreshing or explicitly
      // rechecking an existing record updates evidence only. It must
      // not move the queue, stamp/clear handedOverAt, rebuild a
      // scheduled trigger, or auto-hand-over merely because a new
      // caliber now passes. Auto-handover is reserved for a new
      // upload or the user's explicit repair confirmation.
      const saved = await db
        .update(schema.fitRecords)
        .set({
          ...(rewriteFile && rechecked.corrected
            ? { correctedData: Buffer.from(storedBytes) }
            : {}),
          correctedFilename: row.correctedFilename.replace(
            /(_real)(_real)+(\.fit)$/i,
            "$1$3",
          ),
          verdict: report.verdict,
          slopeGate: report.slopeGate,
          summaryJson: JSON.stringify(report.summary),
          reportJson: JSON.stringify(report),
          updatedAt: new Date(Math.max(Date.now(),row.updatedAt.getTime()+1)),
        })
        .where(sameRevision(row)).returning({id:schema.fitRecords.id});
      if (!saved.length) throw new RecordChanged();
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      if (!record) throw new Error("重新检查后读取记录失败");
      return {
        record,
        message:
          "重新检查完成：只更新检查报告，队列状态、交接标记和原定时时间都没动，也没有自动交接或新排上传。",
      };
    },
  }),


  startUpload: defineAction({
    description:
      "User tapped 「交给小小v」 in the space (also the warn-confirm and manual-retry entry; with the auto-handover switch on, check-pass records reach the same branch without the tap): stamp handedOverAt, confirm any slope-gate hold (never a GPS-track mismatch, which blocks outright), then check the FIT activity end instant in the stored corrected file. End + 5 minute buffer already passed: directly dispatch an agent task to import the latest corrected/repaired file into iGPSport (cloud browser, dedupe first: date + start ±1 min + distance ±0.05 km + duration ±5 s), writing back via reportUploadResult. Trigger still in the future: do NOT import now — the record enters 已定时 (scheduled) with trigger = end + 5 minutes expressed in Beijing time (local timezone judged by the track ENDPOINT via Open-Meteo timezone=auto, else the file's activity.local_timestamp offset, labelled either way) and the space-internal minute poller (fireDueScheduledUploads) fires it then; no visible per-record cron card is ever created. Tapping again while scheduled/uploading never creates a second schedule or import; tapping after a final failure resets the one automatic retry.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      record: recordSchema,
      dispatched: z.boolean(),
      mode: z.enum([
        "immediate",
        "scheduled",
        "already_scheduled",
        "queued_fallback",
        "already_uploading",
      ]),
      message: z.string(),
    }),
    async handler(ctx, args) {
      return runUploadBranch(ctx, args.id, "manual");
    },
  }),
  reportScheduleResult: defineAction({
    description:
      "For the assistant: write back the outcome of creating the one-time cron job for a scheduled record — success with the cron job id (record stays 已定时, now confirmed), or failure with the reason (record returns to pending_upload/待交付 with the failure shown, retryable via 「交给小小v」). If the record is no longer scheduled (user cancelled/held it meanwhile) nothing changes and the caller must delete the cron job it just created.",
    request: z.object({
      id: z.number().int().positive(),
      success: z.boolean(),
      cronJobId: z.string().trim().max(200).optional(),
      error: z.string().trim().max(1000).optional(),
    }),
    response: z.object({ record: recordSchema.nullable() }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) return { record: null };
      if (meta.status !== "scheduled") {
        const record = await loadRecordOut(ctx, args.id);
        return { record };
      }
      const db = ctx.db<typeof schema>();
      if (args.success) {
        const changed = await db
          .update(schema.fitRecords)
          .set({
            scheduleState: "created",
            scheduleCronId: args.cronJobId ?? meta.scheduleCronId,
            scheduleError: null,
            updatedAt: new Date(),
          })
          .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
        if (!changed.length) throw new RecordChanged();
      } else {
        const changed = await db
          .update(schema.fitRecords)
          .set({
            status: "pending_upload",
            ...clearedScheduleFields,
            scheduleError: `定时创建失败（${args.error ?? "未注明原因"}），记录已回到待交付，点「交给小小v」可重试。`,
            updatedAt: new Date(),
          })
          .where(sameRevision(meta)).returning({ id: schema.fitRecords.id });
        if (!changed.length) throw new RecordChanged();
      }
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      return { record };
    },
  }),

  beginScheduledUpload: defineAction({
    description:
      "For the assistant's scheduled-upload cron job, at fire time: re-read the record and atomically claim it for import only if it is still 已定时 (scheduled), due, and its GPS track still matches the original point by point. Returns proceed=false (import nothing) when the record was cancelled, held, deleted, already uploaded/uploading, not yet due, or GPS-mismatched. On proceed=true the record is 上传中 and the caller imports using returned attemptId for both getCorrectedFile and reportUploadResult.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      proceed: z.boolean(),
      attemptId: z.string().optional(),
      reason: z.string(),
      record: recordSchema.nullable(),
    }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) {
        return {
          proceed: false,
          reason: "记录已被删除，定时作废，不导入。",
          record: null,
        };
      }
      if (!meta.correctedData)
        return {proceed:false, reason:"缺少可导入的修正版", record:await loadRecordOut(ctx,args.id)};
      if (meta.status !== "scheduled" || meta.held || !meta.handedOverAt) {
        const record = await loadRecordOut(ctx, args.id);
        return {
          proceed: false,
          reason: `记录当前状态是 ${meta.status}${meta.held ? "（已暂缓）" : ""}${!meta.handedOverAt ? "（还没有交给小小v）" : ""}，不是已交给小小v的已定时（用户已取消/暂缓/已上传），定时作废，不导入。`,
          record,
        };
      }
      const dueMs = meta.scheduledUploadAt?.getTime() ?? null;
      if (dueMs === null || Date.now() < dueMs) {
        const record = await loadRecordOut(ctx, args.id);
        return {
          proceed: false,
          reason: `还没到定时触发时间（活动结束北京时间 ${meta.scheduleBeijingEnd ?? "未知"}，缓冲 5 分钟后触发），不导入。`,
          record,
        };
      }
      try {
        await enforceGpsGate(ctx, meta);
        await enforceSdkGate(ctx, meta);
      } catch (e) {
        const record = await loadRecordOut(ctx, args.id);
        return {
          proceed: false,
          reason: e instanceof Error ? e.message : "GPS 硬校验不通过，不导入。",
          record,
        };
      }
      const db = ctx.db<typeof schema>();
      const attemptId = crypto.randomUUID();
      const claimed = await db
        .update(schema.fitRecords)
        .set({
          status: "uploading",
          uploadTaskId: attemptToken(attemptId),
          held: false,
          uploadError: null,
          scheduledUploadAt: null,
          scheduleTimezone: null,
          scheduleLocalEnd: null,
          scheduleBeijingEnd: null,
          scheduleSource: null,
          scheduleCronId: null,
          scheduleState: null,
          scheduleError: null,
          uploadStartedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(claimCondition(meta,"scheduled")).returning({id:schema.fitRecords.id});
      if (!claimed.length) return {proceed:false, reason:"已被认领或记录有变化", record:await loadRecordOut(ctx,args.id)};
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      return {
        proceed: true,
        attemptId,
        reason: "已定时且到点，GPS 逐点一致，可以导入 iGPSport。",
        record,
      };
    },
  }),

  fireScheduledUpload: defineAction({
    description:
      "Fire one 已定时 record (manual/external trigger): re-read it and, only if it is still 已定时 (scheduled), due, handed over, and its GPS track still matches the original point by point, claim it and dispatch the agent task that imports it into iGPSport (dedupe first, write back via reportUploadResult). Cancelled/held/deleted/already-uploaded/not-due/GPS-mismatched records import nothing. The regular trigger is the minute poller fireDueScheduledUploads.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      proceed: z.boolean(),
      reason: z.string(),
      record: recordSchema.nullable(),
    }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) {
        return {
          proceed: false,
          reason: "记录已被删除，定时作废，不导入。",
          record: null,
        };
      }
      if (!meta.correctedData)
        return {proceed:false, reason:"缺少可导入的修正版", record:await loadRecordOut(ctx,args.id)};
      if (meta.status !== "scheduled" || meta.held || !meta.handedOverAt) {
        const record = await loadRecordOut(ctx, args.id);
        return {
          proceed: false,
          reason: `记录当前状态是 ${meta.status}${meta.held ? "（已暂缓）" : ""}，不是已交给小小v的已定时（用户已取消/暂缓/已上传），定时作废，不导入。`,
          record,
        };
      }
      const dueMs = meta.scheduledUploadAt?.getTime() ?? null;
      if (dueMs === null || Date.now() < dueMs) {
        const record = await loadRecordOut(ctx, args.id);
        return {
          proceed: false,
          reason: `还没到定时触发时间（活动结束北京时间 ${meta.scheduleBeijingEnd ?? "未知"}，缓冲 5 分钟后触发），不导入。`,
          record,
        };
      }
      try {
        await enforceGpsGate(ctx, meta);
        await enforceSdkGate(ctx, meta);
      } catch (e) {
        const record = await loadRecordOut(ctx, args.id);
        return {
          proceed: false,
          reason: e instanceof Error ? e.message : "GPS 硬校验不通过，不导入。",
          record,
        };
      }
      const outcome = await dispatchImmediateUpload(ctx, meta, "scheduled").catch(e => {
        if (e instanceof RecordChanged) return {dispatched:false,message:e.message};
        throw e;
      });
      const record = await loadRecordOut(ctx, args.id);
      return {
        proceed: outcome.dispatched,
        reason: outcome.message,
        record,
      };
    },
  }),

  fireDueScheduledUploads: defineAction({
    description:
      "Silent minute poller (builder-installed space-action cron fit-scheduled-upload-poller, the ONLY schedule trigger — no visible per-record cron cards): fire every 已定时 record whose trigger instant (activity end + 5 minute buffer) has arrived — re-read each one and, only if still scheduled, handed over by the user's 「交给小小v」 tap, not held, and GPS-identical to the original, claim it and dispatch the iGPSport import agent (dedupe first, write back via reportUploadResult). Cancelled/held/deleted/already-uploaded/not-yet-due records import nothing. This poller exists because a space-dispatched agent cannot create per-record cron jobs (cron.add needs a durable presentation chat owner; the dispatched agent has no cron.add_artifact_action tool — verified 2026-12-12).",
    request: z.object({}),
    response: z.object({
      firedIds: z.array(z.number()),
      skippedIds: z.array(z.number()),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ id: schema.fitRecords.id })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.status, "scheduled"))
        .orderBy(schema.fitRecords.id);
      const firedIds: number[] = [];
      const skippedIds: number[] = [];
      for (const row of rows) {
        const meta = await loadMeta(ctx, row.id);
        if (
          !meta ||
          meta.status !== "scheduled" ||
          !meta.correctedData ||
          meta.held ||
          !meta.handedOverAt ||
          !meta.scheduledUploadAt ||
          meta.scheduledUploadAt.getTime() > Date.now()
        ) {
          skippedIds.push(row.id);
          continue;
        }
        try {
          await enforceGpsGate(ctx, meta);
          await enforceSdkGate(ctx, meta);
        } catch {
          skippedIds.push(row.id);
          continue;
        }
        try {
          const outcome = await dispatchImmediateUpload(ctx, meta, "scheduled");
          (outcome.dispatched ? firedIds : skippedIds).push(row.id);
        } catch {
          skippedIds.push(row.id);
        }
      }
      return { firedIds, skippedIds };
    },
  }),


  getRepairDetail: defineAction({
    description:
      "Before/after view of the most recent in-space repair: summary comparison, each repaired segment with original -> new values, and a downsampled speed/power/HR/grade series with repaired points marked. Null when the record was never repaired.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ detail: repairDetailSchema.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          previousData: schema.fitRecords.previousData,
          correctedData: schema.fitRecords.correctedData,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      if (!row.previousData || !row.correctedData) return { detail: null };
      const detail = buildRepairDetail(
        new Uint8Array(row.previousData),
        new Uint8Array(row.correctedData),
      );
      return { detail };
    },
  }),

  getRecordDetail: defineAction({
    description:
      "Detail view for one record (auto-opened by the client after upload, map shown by default): the record with fresh read-only official Garmin SDK (@garmin/fitsdk) and GPS-vs-original point-by-point cross-checks of the stored corrected file (never changes queue status or the stored file), plus the GPS track and speed/power/HR/grade/altitude series downsampled to real samples with repaired points marked. Records without GPS report hasGps=false and still return the curves.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      record: recordSchema,
      track: trackSchema.nullable(),
      trackError: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          originalData: schema.fitRecords.originalData,
          correctedData: schema.fitRecords.correctedData,
          previousData: schema.fitRecords.previousData,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      const record = await loadRecordOut(ctx, args.id);
      if (!record) throw new Error("记录不存在");
      if (!row.correctedData) {
        return {
          record,
          track: null,
          trackError: "这条记录没有可展示的修正版文件（原文件无法解析）",
        };
      }
      const bytes = new Uint8Array(row.correctedData);
      // Read-only backfill: re-run the SDK check for display only. The
      // stored report, verdict, queue status, and file are untouched, so
      // a historical or already-queued record is never moved by opening
      // its detail page.
      const sdk = runSdkCheck(bytes, record.report, true);
      let merged = withGpsIntegrityCheck(
        withSdkCheck(record.report, sdk),
        new Uint8Array(row.originalData),
        bytes,
      );
      if (!merged.weather) {
        // Report stored before the weather rule: show what is actually
        // in the file (read-only; opening the detail never fetches or
        // rewrites anything).
        const existing = existingWeatherInfo(bytes);
        merged = withWeatherCheck(
          merged,
          existing ??
            notAddedWeatherInfo(
              "这条是旧报告，尚未按新规则补天气；回列表点「重新检查」会按轨迹 GPS 位置与活动时间补",
            ),
        );
      }
      const detailRecord = {
        ...record,
        // Instant evidence owns the displayed check conclusion and
        // slope gate; status/handedOverAt/schedule above remain the
        // stored delivery facts. This keeps the conclusion card,
        // filter counts and every detail delivery entry on one report
        // without letting a read-only opening move the queue.
        verdict: merged.verdict,
        slopeGate: merged.slopeGate,
        report: merged,
        summary: merged.summary,
      };
      let track: z.infer<typeof trackSchema> | null = null;
      let trackError: string | null = null;
      try {
        track = buildTrackDetail(
          bytes,
          row.previousData ? new Uint8Array(row.previousData) : null,
          merged.meterSummary,
        );
      } catch (e) {
        trackError = `轨迹数据读取失败：${e instanceof Error ? e.message : String(e)}`;
      }
      return { record: detailRecord, track, trackError };
    },
  }),

  backfillWeather: defineAction({
    description:
      "One-time stock backfill for the weather rule: for every not-yet-uploaded record (pending_confirm / pending_upload / upload_failed) whose corrected file has no weather_conditions, fetch Open-Meteo weather for its GPS track positions + activity times (forecast data, labelled as such, for future activities) and write it in, re-running SDK and GPS-vs-original checks. Queue status and held state are preserved exactly and nothing is uploaded; already-uploaded, uploading, and cancelled records are never touched, and records that already have weather are skipped. Safe to run again: only records still missing weather are retried.",
    request: z.object({}),
    response: z.object({
      results: z.array(
        z.object({
          id: z.number(),
          status: queueStatusSchema,
          weatherStatus: z.enum(["existing", "added", "not_added", "skipped"]),
          count: z.number(),
          reason: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.fitRecords.id,
          version: schema.fitRecords.version, updatedAt: schema.fitRecords.updatedAt,
          held: schema.fitRecords.held, uploadTaskId: schema.fitRecords.uploadTaskId,
          scheduledUploadAt: schema.fitRecords.scheduledUploadAt, handedOverAt: schema.fitRecords.handedOverAt,
          originalData: schema.fitRecords.originalData,
          correctedData: schema.fitRecords.correctedData,
          status: schema.fitRecords.status,
          reportJson: schema.fitRecords.reportJson,
        })
        .from(schema.fitRecords)
        .orderBy(schema.fitRecords.id);
      const results: {
        id: number;
        status: z.infer<typeof queueStatusSchema>;
        weatherStatus: "existing" | "added" | "not_added" | "skipped";
        count: number;
        reason: string | null;
      }[] = [];
      for (const row of rows) {
        if (
          row.status === "uploaded" ||
          row.status === "uploading" ||
          row.status === "scheduled" ||
          row.status === "cancelled" ||
          !row.correctedData
        ) {
          results.push({
            id: row.id,
            status: row.status,
            weatherStatus: "skipped",
            count: 0,
            reason: null,
          });
          continue;
        }
        const corrected = new Uint8Array(row.correctedData);
        const existing = existingWeatherInfo(corrected);
        if (existing) {
          results.push({
            id: row.id,
            status: row.status,
            weatherStatus: "existing",
            count: existing.count,
            reason: null,
          });
          continue;
        }
        const analyzed = analyzeFit(corrected);
        const baseBytes = analyzed.corrected ?? corrected;
        const finalized = await finalizeWithWeather(
          analyzed.report,
          baseBytes,
          new Uint8Array(row.originalData),
        );
        // Preserve queue status/held exactly: only the file (when
        // weather was added) and the report are refreshed.
        const backfillReport = preserveCorrectionHistory(
          finalized.report,
          row.reportJson,
        );
        const saved = await db
          .update(schema.fitRecords)
          .set({
            correctedData: Buffer.from(finalized.bytes),
            verdict: backfillReport.verdict,
            slopeGate: backfillReport.slopeGate,
            summaryJson: JSON.stringify(backfillReport.summary),
            reportJson: JSON.stringify(backfillReport),
            updatedAt: new Date(),
          })
          .where(sameRevision(row)).returning({id:schema.fitRecords.id});
        if (!saved.length) {
          results.push({id:row.id,status:row.status,weatherStatus:"skipped",count:0,reason:"记录已变化"});
          continue;
        }
        results.push({
          id: row.id,
          status: row.status,
          weatherStatus: finalized.weather.status,
          count: finalized.weather.count,
          reason: finalized.weather.reason,
        });
      }
      ctx.invalidateQueries();
      return { results };
    },
  }),

  listPendingUpload: defineAction({
    description:
      "For the assistant: list records the user has already handed over by tapping 「交给小小v」 but that are still waiting in the queue (status pending_upload, handedOverAt set — e.g. the immediate dispatch or schedule creation failed — and GPS track point-by-point identical to the original), oldest first, with corrected filename and activity summary. Records still in 待交付 that the user has NOT handed over (handedOverAt null, including stock records) are never listed and must not be imported or scheduled. Before importing any listed record, check its activity end time in the summary: if end + 5 minute buffer is still in the future do NOT import now and do NOT create a cron card — hand it back through startUpload so the space-internal minute poller fires it at the trigger instant. Records whose GPS differs are excluded outright.",
    request: z.object({}),
    response: z.object({
      records: z.array(
        z.object({
          id: z.number(),
          originalFilename: z.string(),
          correctedFilename: z.string(),
          verdict: checkStatusSchema,
          version: z.number(),
          summary: summarySchema,
          gpsCheck: gpsCheckSchema,
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.fitRecords.id,
          originalFilename: schema.fitRecords.originalFilename,
          correctedFilename: schema.fitRecords.correctedFilename,
          originalData: schema.fitRecords.originalData,
          correctedData: schema.fitRecords.correctedData,
          verdict: schema.fitRecords.verdict,
          version: schema.fitRecords.version,
          reportJson: schema.fitRecords.reportJson,
          createdAt: schema.fitRecords.createdAt,
          handedOverAt: schema.fitRecords.handedOverAt,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.status, "pending_upload"))
        .orderBy(schema.fitRecords.id);
      // Handover gate: only records the user tapped 「交给小小v」 on
      // (handedOverAt set) may be surfaced for import/scheduling.
      return {
        records: rows.flatMap((row) => {
          if (!row.correctedData || !row.handedOverAt) return [];
          const gpsCheck = compareGpsIntegrity(
            new Uint8Array(row.originalData),
            new Uint8Array(row.correctedData),
          );
          if (gpsCheck.status !== "pass") return [];
          const sdk = runSdkCheck(
            new Uint8Array(row.correctedData),
            JSON.parse(row.reportJson) as FitReport,
            false,
          );
          if (sdk.status === "fail") return [];
          return [
            {
              id: row.id,
              originalFilename: row.originalFilename,
              correctedFilename: row.correctedFilename,
              verdict: row.verdict,
              version: row.version,
              summary: fillEndSummary(
            normalizeSummary(
              (JSON.parse(row.reportJson) as FitReport).summary,
            ),
            row.correctedData,
          ),
              gpsCheck,
              createdAt: row.createdAt.toISOString(),
            },
          ];
        }),
      };
    },
  }),

  getCorrectedFile: defineAction({
    description:
      "For the assistant: pass the dispatched attemptId on all new imports. downloadOnly is reserved for the local UI. Fetch the latest corrected/repaired FIT file for a record as base64, ready to upload to iGPSport, with the GPS-vs-original point-by-point check (gpsCheck.status must be pass before importing).",
    request: z.object({ downloadOnly:z.boolean().optional(), attemptId: z.string().uuid().optional(), id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      filename: z.string(),
      dataBase64: z.string(),
      verdict: checkStatusSchema,
      status: queueStatusSchema,
      version: z.number(),
      gpsCheck: gpsCheckSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          uploadTaskId: schema.fitRecords.uploadTaskId,
          correctedFilename: schema.fitRecords.correctedFilename,
          originalData: schema.fitRecords.originalData,
          correctedData: schema.fitRecords.correctedData,
          verdict: schema.fitRecords.verdict,
          status: schema.fitRecords.status,
          version: schema.fitRecords.version,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      if (!row.correctedData) throw new Error("这条记录没有修正版文件");
      // No attempt is supplied by the existing local file download button.
      if (!args.downloadOnly && row.status === "uploading" && attemptOf(row) !== args.attemptId)
        throw new Error("请提供本次导入的 attemptId");
      if (args.attemptId && (row.status !== "uploading" || attemptOf(row) !== args.attemptId))
        throw new Error("该导入尝试已过期，请停止导入");
      return {
        id: args.id,
        filename: row.correctedFilename,
        dataBase64: Buffer.from(row.correctedData).toString("base64"),
        verdict: row.verdict,
        status: row.status,
        version: row.version,
        gpsCheck: compareGpsIntegrity(
          new Uint8Array(row.originalData),
          new Uint8Array(row.correctedData),
        ),
      };
    },
  }),

  getOriginalFile: defineAction({
    description: "Fetch the untouched original FIT file for a record as base64.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      filename: z.string(),
      dataBase64: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select({
          originalFilename: schema.fitRecords.originalFilename,
          originalData: schema.fitRecords.originalData,
        })
        .from(schema.fitRecords)
        .where(eq(schema.fitRecords.id, args.id))
        .limit(1);
      if (!row) throw new Error("记录不存在");
      return {
        id: args.id,
        filename: row.originalFilename,
        dataBase64: Buffer.from(row.originalData).toString("base64"),
      };
    },
  }),

  reportUploadResult: defineAction({
    description:
      "Echo attemptId from the dispatch instruction. Omit only for legacy tasks. For the assistant: write back the iGPSport upload outcome for a record — success with the activity detail URL, or failure with the reason. Failure handling: the first failure of an in-flight import is retried automatically once (a fresh import task is dispatched, uploadRetryCount becomes 1, status stays 上传中）; a failure after that retry is final — status upload_failed with the reason and retry count shown, and notices are dispatched on BOTH channels — WeChat via the existing bridge and the 骑行空间 side chat (reportWechatNotifyResult writes back per channel). On success, notices are dispatched on the same BOTH channels — never the main chat — with activity name/distance/detail link (reportSuccessNotifyResult writes back per channel; a duplicate success report never re-notifies). Reports for records not in flight never trigger a retry.",
    request: z.object({
      attemptId: z.string().uuid().optional(),
      id: z.number().int().positive(),
      success: z.boolean(),
      detailUrl: z.string().trim().max(1000).optional(),
      error: z.string().trim().max(1000).optional(),
    }),
    response: z.object({
      record: recordSchema,
      // retry: automatic retry dispatched; final: stopped + WeChat
      // notice dispatched; success/ignore: nothing further.
      outcome: z.enum(["success", "retry", "final", "ignore"]),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const meta = await loadMeta(ctx, args.id);
      if (!meta) throw new Error("记录不存在");
      const db = ctx.db<typeof schema>();
      const ignore = async () => {
        const record = await loadRecordOut(ctx,args.id);
        if (!record) throw new Error("记录不存在");
        return {record, outcome:"ignore" as const, message:"尝试已结束或已变化，不重复派发和通知。"};
      };
      if (attemptOf(meta) !== args.attemptId) return ignore();
      if (args.success) {
        const plan = uploadSuccessPlan(meta, args.detailUrl, new Date());
        if (plan.kind === "ignore") {
          const record = await loadRecordOut(ctx, args.id);
          if (!record) throw new Error("记录不存在");
          return {
            record,
            outcome: "ignore" as const,
            message: `记录当前状态是 ${meta.status}，不在导入中，这次成功回写不改变状态、不发通知。`,
          };
        }
        if (plan.kind === "first") {
          const won = await db
            .update(schema.fitRecords)
            .set({
              status: "uploaded" as const,
              detailUrl: plan.detailUrl,
              uploadError: null,
              scheduleState: null,
              uploadStartedAt: null,
              uploadedAt: plan.uploadedAt,
              updatedAt: new Date(),
            })
            .where(inFlight(meta))
            .returning({ id: schema.fitRecords.id });
          if (!won.length) {
            const record = await loadRecordOut(ctx, args.id);
            if (!record) throw new Error("记录不存在");
            return { record, outcome: "ignore" as const, message: "该次导入已结束或已变化，不重复回写和通知。" };
          }
          ctx.invalidateQueries();
        }
        // Success notices on both channels (WeChat + 骑行空间 side chat),
        // once per import: a duplicate success report never re-notifies.
        if (plan.shouldNotify) {
          await dispatchSuccessNotices(ctx, meta, plan.detailUrl);
        }
        const record = await loadRecordOut(ctx, args.id);
        if (!record) throw new Error("记录不存在");
        return {
          record,
          outcome: "success" as const,
          message:
            plan.kind === "duplicate"
              ? "这条此前已经导入；重复成功回写保留首次导入时间、已有详情链接和通知结果，没有重复通知。"
              : meta.uploadRetryCount > 0
                ? `自动重试第 ${meta.uploadRetryCount} 次已导入 iGPSport。`
                : "已导入 iGPSport。",
        };
      }
      const error = args.error ?? "上传失败（未注明原因）";
      // Orchestration (retry once -> final + WeChat) lives in
      // uploadRules.handleUploadFailure with dispatch/notify injected
      // here, so tests can run the full sequence with fakes.
      let owner = meta;
      const retryId = crypto.randomUUID();
      const flow = await handleUploadFailure(
        { status: meta.status, uploadRetryCount: meta.uploadRetryCount },
        error,
        {
          gpsGate: async () => {
            try {
              await enforceGpsGate(ctx, meta);
              await enforceSdkGate(ctx, meta);
              return { ok: true as const };
            } catch (e) {
              if (e instanceof RecordChanged) throw e;
              return {
                ok: false as const,
                reason: e instanceof Error ? e.message : String(e),
              };
            }
          },
          dispatchRetry: async () => {
            const result = await dispatchImmediateUpload(ctx, meta, "retry", retryId);
            if (!result.dispatched) {
              const claimed = await loadMeta(ctx,args.id);
              if (!claimed || claimed.status !== "uploading" || attemptOf(claimed) !== retryId)
                throw new RecordChanged();
              owner = claimed;
            }
            return result;
          },
          markFinal: async (finalError) => {
            const changed = await db
              .update(schema.fitRecords)
              .set({
                status: "upload_failed" as const,
                scheduledUploadAt: null,
                scheduleTimezone: null,
                scheduleLocalEnd: null,
                scheduleBeijingEnd: null,
                scheduleSource: null,
                scheduleCronId: null,
                scheduleState: null,
                scheduleError: null,
                uploadStartedAt: null,
                uploadError: finalError,
                updatedAt: new Date(),
              })
              .where(inFlight(owner)).returning({id:schema.fitRecords.id});
            if (!changed.length) throw new RecordChanged();
            ctx.invalidateQueries();
          },
          notify: async (notifyError) => {
            const fresh = await loadMeta(ctx,args.id);
            if (fresh && attemptOf(fresh) === attemptOf(owner) &&
                (fresh.status === "upload_failed" || fresh.status === "pending_confirm"))
              await dispatchFailureNotices(ctx, fresh, notifyError);
          },
        },
      ).catch(e => {
        if (e instanceof RecordChanged) return null;
        throw e;
      });
      if (!flow) return ignore();
      const record = await loadRecordOut(ctx, args.id);
      if (!record) throw new Error("记录不存在");
      return { record, outcome: flow.outcome, message: flow.message };
    },
  }),

  reportWechatNotifyResult: defineAction({
    description:
      "Echo attemptId from the dispatch instruction. Omit only for legacy tasks. For the assistant: write back whether the final-failure notices actually went out on each channel — WeChat via the existing bridge (success/error) and the 骑行空间 side chat (sideChatSuccess/sideChatError). Success stamps the per-channel notified-at; failure records the reason on the record so the space shows which notice did not arrive.",
    request: z.object({
      attemptId: z.string().uuid().optional(),
      id: z.number().int().positive(),
      success: z.boolean(),
      error: z.string().trim().max(1000).optional(),
      sideChatSuccess: z.boolean().optional(),
      sideChatError: z.string().trim().max(1000).optional(),
    }),
    response: z.object({ record: recordSchema.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owner = await loadMeta(ctx,args.id);
      if (!owner || attemptOf(owner) !== args.attemptId || (owner.status !== "upload_failed" && owner.status !== "pending_confirm"))
        return {record:await loadRecordOut(ctx,args.id)};
      await db
        .update(schema.fitRecords)
        .set({
          ...(args.success
            ? { wechatNotifiedAt: new Date(), wechatNotifyError: null }
            : {
                wechatNotifyError: `微信通知发送失败：${args.error ?? "未注明原因"}`,
              }),
          ...(args.sideChatSuccess === undefined
            ? {}
            : args.sideChatSuccess
              ? {
                  failureSideChatNotifiedAt: new Date(),
                  failureSideChatNotifyError: null,
                }
              : {
                  failureSideChatNotifyError: `骑行空间旁聊通知发送失败：${args.sideChatError ?? "未注明原因"}`,
                }),
          updatedAt: new Date(),
        })
        .where(and(sameAttempt(owner),eq(schema.fitRecords.status,owner.status)));
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      return { record };
    },
  }),
  reportSuccessNotifyResult: defineAction({
    description:
      "Echo attemptId from the dispatch instruction. Omit only for legacy tasks. For the assistant: write back whether the success notices actually went out on each channel — WeChat via the existing bridge and the 骑行空间 side chat (never the main chat). Success stamps the per-channel notified-at; failure records the reason so the space shows which channel did not arrive.",
    request: z.object({
      attemptId: z.string().uuid().optional(),
      id: z.number().int().positive(),
      wechatSuccess: z.boolean(),
      sideChatSuccess: z.boolean(),
      wechatError: z.string().trim().max(1000).optional(),
      sideChatError: z.string().trim().max(1000).optional(),
    }),
    response: z.object({ record: recordSchema.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owner = await loadMeta(ctx,args.id);
      if (!owner || attemptOf(owner) !== args.attemptId || owner.status !== "uploaded")
        return {record:await loadRecordOut(ctx,args.id)};
      await db
        .update(schema.fitRecords)
        .set({
          ...(args.wechatSuccess
            ? {
                successWechatNotifiedAt: new Date(),
                successWechatNotifyError: null,
              }
            : {
                successWechatNotifyError: `微信成功通知发送失败：${args.wechatError ?? "未注明原因"}`,
              }),
          ...(args.sideChatSuccess
            ? { sideChatNotifiedAt: new Date(), sideChatNotifyError: null }
            : {
                sideChatNotifyError: `骑行空间旁聊成功通知发送失败：${args.sideChatError ?? "未注明原因"}`,
              }),
          updatedAt: new Date(),
        })
        .where(and(sameAttempt(owner),eq(schema.fitRecords.status,owner.status)));
      ctx.invalidateQueries();
      const record = await loadRecordOut(ctx, args.id);
      return { record };
    },
  }),
} satisfies ActionsModule;
