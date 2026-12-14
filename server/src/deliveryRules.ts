// Shared, dependency-free delivery caliber for the client and server.
//
// The interface uses these helpers to decide which explicit IDs a batch
// button represents and how a record's current stage is worded. The
// server runs the same eligibility check again against a freshly read
// row plus fresh GPS/SDK evidence before it stamps a handover, so a
// stale button can never widen the batch or bypass a hard gate.

export type DeliveryQueueStatus =
  | "pending_confirm"
  | "pending_upload"
  | "scheduled"
  | "uploading"
  | "uploaded"
  | "upload_failed"
  | "cancelled";

export type DeliveryVerdict = "pass" | "warn" | "fail";

export interface DeliveryReportLike {
  verdict?: DeliveryVerdict;
  slopeGate?: boolean;
  checks: { id?: string; status: DeliveryVerdict }[];
  gpsCheck?: {
    status: "pass" | "fail" | "unavailable";
    evidence?: string;
  } | null;
  sdkCheck?: {
    status: "pass" | "warn" | "fail" | "unavailable";
    mismatches?: string[];
    decodeErrors?: string[];
  } | null;
}

export interface DeliveryRecordLike {
  status: DeliveryQueueStatus;
  held: boolean;
  hasCorrected: boolean;
  verdict: DeliveryVerdict;
  slopeGate: boolean;
  handedOverAt: string | Date | null;
  scheduledUploadAt: string | Date | null;
  report: DeliveryReportLike;
}

/** The report is the current check evidence; the queue column can be
 * older after a read-only detail merge or an older-caliber refresh. */
export function currentVerdict(record: {
  verdict: DeliveryVerdict;
  report: { verdict?: DeliveryVerdict };
}): DeliveryVerdict {
  return record.report.verdict ?? record.verdict;
}

export function currentSlopeGate(record: DeliveryRecordLike): boolean {
  return record.report.slopeGate ?? record.slopeGate;
}

export interface HardGateFailure {
  kind: "gps" | "sdk" | "gps_sdk";
  label: string;
  reason: string;
}

/** Only an explicit GPS mismatch or explicit Garmin SDK failure is a
 * hard delivery block. SDK unavailable is deliberately not included:
 * it is not a pass, but the existing individual manual flow remains. */
export function hardGateFailure(
  record: Pick<DeliveryRecordLike, "report">,
): HardGateFailure | null {
  const gps = record.report.gpsCheck;
  const sdk = record.report.sdkCheck;
  const gpsFailed = gps?.status === "fail";
  const sdkFailed = sdk?.status === "fail";
  if (!gpsFailed && !sdkFailed) return null;
  const reasons = [
    gpsFailed
      ? `GPS 校验未通过${gps.evidence ? `：${gps.evidence}` : ""}`
      : "",
    sdkFailed
      ? `佳明 SDK 校验未通过${
          sdk.mismatches?.length
            ? `：${sdk.mismatches.join("；")}`
            : sdk.decodeErrors?.length
              ? `：${sdk.decodeErrors.join("；")}`
              : ""
        }`
      : "",
  ].filter(Boolean);
  return {
    kind: gpsFailed && sdkFailed ? "gps_sdk" : gpsFailed ? "gps" : "sdk",
    label:
      gpsFailed && sdkFailed
        ? "GPS 与佳明 SDK 硬校验未通过"
        : gpsFailed
          ? "GPS 校验未通过"
          : "佳明 SDK 校验未通过",
    reason: reasons.join("；"),
  };
}

export function sdkUnavailable(
  record: Pick<DeliveryRecordLike, "report">,
): boolean {
  return record.report.sdkCheck?.status === "unavailable";
}

export type BatchEligibility =
  | { eligible: true; reason: null }
  | { eligible: false; reason: string };

/** Batch delivery is narrower than an individual confirmation. A
 * historical handedOverAt never rescues a warning/failure, and every
 * current check plus both hard checks must actually pass. */
export function batchEligibility(
  record: DeliveryRecordLike,
): BatchEligibility {
  if (record.status !== "pending_upload") {
    return {
      eligible: false,
      reason: `当前状态不是待交付（${record.status}），批量交付跳过`,
    };
  }
  if (record.held) {
    return { eligible: false, reason: "这条已暂缓，批量交付跳过" };
  }
  if (!record.hasCorrected) {
    return { eligible: false, reason: "这条没有可交付的修正版，批量交付跳过" };
  }
  const hard = hardGateFailure(record);
  if (hard) {
    return {
      eligible: false,
      reason: `${hard.reason}，硬校验未通过，批量交付跳过`,
    };
  }
  const verdict = currentVerdict(record);
  if (verdict !== "pass") {
    return {
      eligible: false,
      reason:
        "当前检查有警告/不通过，即使历史上有交接标记也不批量带入；请逐条审核后人工确认",
    };
  }
  if (record.report.checks.length === 0) {
    return { eligible: false, reason: "没有当前检查结果，批量交付跳过" };
  }
  const flagged = record.report.checks.filter(
    (check) => check.status !== "pass",
  );
  if (flagged.length > 0) {
    return {
      eligible: false,
      reason: `当前仍有 ${flagged.length} 项检查不是通过，批量交付跳过；请逐条审核`,
    };
  }
  if (currentSlopeGate(record)) {
    return { eligible: false, reason: "坡度门仍需人工确认，批量交付跳过" };
  }
  if (record.report.gpsCheck?.status !== "pass") {
    return {
      eligible: false,
      reason: "GPS 硬校验不是明确通过，批量交付跳过",
    };
  }
  if (record.report.sdkCheck?.status !== "pass") {
    return {
      eligible: false,
      reason: sdkUnavailable(record)
        ? "佳明 SDK 第二意见未完成，不能当通过，批量交付跳过；仍可逐条人工确认"
        : "佳明 SDK 校验不是明确通过，批量交付跳过",
    };
  }
  return { eligible: true, reason: null };
}

export type DeliveryStage =
  | "not_handed_over"
  | "handed_over"
  | "dispatched"
  | "waiting_redispatch"
  | "imported"
  | "import_failed"
  | "cancelled";

/** Handover, dispatch and import are different facts. In particular,
 * pending_upload + handedOverAt is the queued-fallback state: the user
 * handed it over, but no import task is currently dispatched. */
export function deliveryStage(record: DeliveryRecordLike): DeliveryStage {
  if (record.status === "cancelled") return "cancelled";
  if (record.status === "uploaded") return "imported";
  if (record.status === "uploading") return "dispatched";
  if (record.status === "upload_failed") return "import_failed";
  if (record.status === "pending_upload" && record.handedOverAt) {
    return "waiting_redispatch";
  }
  if (record.handedOverAt) return "handed_over";
  return "not_handed_over";
}

export function deliveryStatusLabel(record: DeliveryRecordLike): string {
  if (record.status === "cancelled") return "已取消";
  if (record.held && record.status === "pending_confirm") return "已暂缓";
  if (record.status === "scheduled" && !record.handedOverAt) {
    return "待我确认";
  }
  switch (deliveryStage(record)) {
    case "imported":
      return "已导入 iGPSport";
    case "dispatched":
      return "已派发 · 导入中";
    case "waiting_redispatch":
      return "等待重新派发";
    case "import_failed":
      return "已交付 · 导入失败";
    case "handed_over":
      return record.status === "scheduled"
        ? "已交付 · 已定时"
        : "已交付 · 待我确认";
    case "cancelled":
      return "已取消";
    case "not_handed_over":
      return record.status === "pending_upload" ? "待交付" : "待我确认";
  }
}

export type BatchStage =
  | "scheduled"
  | "dispatched"
  | "waiting_redispatch"
  | "not_handed_over";

export interface BatchHandoverResult {
  id: number;
  ok: boolean;
  mode: string | null;
  stage: BatchStage;
  message: string;
}

export interface BatchHandoverSummary {
  requested: number;
  scheduled: number;
  dispatched: number;
  waitingRedispatch: number;
  notHandedOver: number;
}

export type BatchHandoverOutcome =
  | "empty"
  | "all_success"
  | "partial_failure"
  | "all_failure";

export function batchStageForMode(mode: string): BatchStage {
  if (mode === "scheduled" || mode === "already_scheduled") {
    return "scheduled";
  }
  if (mode === "immediate" || mode === "already_uploading") {
    return "dispatched";
  }
  if (mode === "queued_fallback") return "waiting_redispatch";
  return "not_handed_over";
}

export function summarizeBatchHandover(
  results: BatchHandoverResult[],
): { summary: BatchHandoverSummary; outcome: BatchHandoverOutcome } {
  const summary: BatchHandoverSummary = {
    requested: results.length,
    scheduled: results.filter((r) => r.stage === "scheduled").length,
    dispatched: results.filter((r) => r.stage === "dispatched").length,
    waitingRedispatch: results.filter(
      (r) => r.stage === "waiting_redispatch",
    ).length,
    notHandedOver: results.filter((r) => r.stage === "not_handed_over")
      .length,
  };
  const completed = summary.scheduled + summary.dispatched;
  const incomplete = summary.waitingRedispatch + summary.notHandedOver;
  return {
    summary,
    outcome:
      results.length === 0
        ? "empty"
        : incomplete === 0
          ? "all_success"
          : completed === 0
            ? "all_failure"
            : "partial_failure",
  };
}

export function batchHandoverMessage(
  summary: BatchHandoverSummary,
  outcome: BatchHandoverOutcome,
): string {
  if (outcome === "empty") return "本次没有指定记录，批量交付零执行。";
  const lead =
    outcome === "all_success"
      ? "批量交付全部完成"
      : outcome === "partial_failure"
        ? "批量交付部分完成"
        : "批量交付未完成";
  return (
    `${lead}：本次 ${summary.requested} 条，已定时 ${summary.scheduled} 条，` +
    `已派发 ${summary.dispatched} 条，等待重新派发 ${summary.waitingRedispatch} 条，` +
    `未交付 ${summary.notHandedOver} 条。已派发只代表导入任务已发出，不代表已经导入 iGPSport。`
  );
}

export interface BatchHandoverDeps {
  load: (
    id: number,
  ) => Promise<
    | { record: DeliveryRecordLike }
    | { reason: string }
    | null
  >;
  run: (id: number) => Promise<{ mode: string; message: string }>;
}

/** Execute exactly the explicit ID set, once per ID. There is no
 * omitted/empty fallback and no database-wide lookup in this layer. */
export async function executeBatchHandover(
  ids: number[],
  deps: BatchHandoverDeps,
): Promise<{
  results: BatchHandoverResult[];
  summary: BatchHandoverSummary;
  outcome: BatchHandoverOutcome;
  message: string;
}> {
  const explicitIds = [...new Set(ids)];
  const results: BatchHandoverResult[] = [];
  for (const id of explicitIds) {
    try {
      const loaded = await deps.load(id);
      if (!loaded) {
        results.push({
          id,
          ok: false,
          mode: null,
          stage: "not_handed_over",
          message: "记录不存在",
        });
        continue;
      }
      if ("reason" in loaded) {
        results.push({
          id,
          ok: false,
          mode: null,
          stage: "not_handed_over",
          message: loaded.reason,
        });
        continue;
      }
      const eligibility = batchEligibility(loaded.record);
      if (!eligibility.eligible) {
        results.push({
          id,
          ok: false,
          mode: null,
          stage: "not_handed_over",
          message: eligibility.reason,
        });
        continue;
      }
      const outcome = await deps.run(id);
      const stage = batchStageForMode(outcome.mode);
      results.push({
        id,
        ok: stage === "scheduled" || stage === "dispatched",
        mode: outcome.mode,
        stage,
        message: outcome.message,
      });
    } catch (error) {
      results.push({
        id,
        ok: false,
        mode: null,
        stage: "not_handed_over",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const { summary, outcome } = summarizeBatchHandover(results);
  return {
    results,
    summary,
    outcome,
    message: batchHandoverMessage(summary, outcome),
  };
}
