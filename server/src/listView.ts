// Pure projection shared by listRecords and the client's mutation cache.
// Keep the complete record exclusively in detail queries.
import type { RecordOut } from "./actions";
import { batchEligibility, deliveryStage, deliveryStatusLabel } from "./deliveryRules";
import { summarizeReport } from "../../client/src/reportSummary";
import { repairDisplayState } from "../../client/src/repairState";
import { meterTrend } from "../../client/src/presentation";

export function listRecord(record: RecordOut) {
  const { report, summary, repairLog: _log, fileSize: _size, cancelledAt: _cancelled,
    createdAt: _created, uploadedAt: _uploaded, uploadStartedAt: _started, uploadRetryCount: _retry,
    statusBeforeCancel: _before, scheduleCronId: _cron, scheduleSource: _source,
    scheduleTimezone: _tz, scheduleLocalEnd: _local, scheduleBeijingEnd: _end,
    scheduleTriggerLocal: _trigger, ...queue } = record;
  const { startTimeUtc, startTimeBeijing, distanceKm, timerSec, avgSpeedKmh,
    ascentM, avgHr, avgPower } = summary;
  const info = summarizeReport(record);
  const { category, kind, label } = repairDisplayState(record);
  const meters = report.meterSummary;
  const trend = meterTrend(meters);
  return {
    ...queue,
    summary: { startTimeUtc, startTimeBeijing, distanceKm, timerSec, avgSpeedKmh,
      ascentM, avgHr, avgPower },
    view: {
      eligible: batchEligibility(record).eligible,
      stage: deliveryStage(record), statusLabel: deliveryStatusLabel(record),
      display: { category, kind, label },
      gpsPassed: report.gpsCheck?.status === "pass",
      hardFailure: info.hardGateFailure?.reason ?? null,
      sdkUnavailable: info.sdkUnavailable,
      conclusion: info.conclusion,
      fixable: info.fixable.length, confirmationCount: info.confirmationCount,
      unfixableCount: info.unfixableCount, appliedCount: info.appliedCount,
      flagged: info.flaggedChecks.length, passed: info.passedChecks.length,
      hasPlan: report.repairPlan.length > 0,
      importantProblem: report.checks.find(c => c.status === "fail")?.title ??
        report.checks.find(c => c.status === "warn")?.title ??
        report.repairPlan[0]?.title ?? report.verdictReasons[0] ?? null,
      trend: { ...trend, totalMeters: meters?.totalMeters ?? null,
        uphillZeroPowerMeters: meters?.uphillZeroPowerMeters ?? null,
        over5Meters: meters?.over5Meters ?? null },
      // Only the two numeric series used by the SVG, in original order.
      elevation: meters?.perKm.map(k => k.ascentM - k.descentM) ?? [],
      problems: meters?.perKm.map(k => k.problemMeters) ?? [],
    },
  };
}
