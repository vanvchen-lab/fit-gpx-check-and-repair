// Pure upload rules (user decisions 2026-12-12), kept dependency-free
// so they can be exercised directly in tests without dispatching a
// real import or notification.

// Dedupe rule: an existing iGPSport record is the same activity only
// when ALL of date, start time (±1 minute), distance (±0.05 km) and
// duration (±5 s) match. Start time is compared to the minute so two
// similar routes on the same day are not mistaken for duplicates.
export function buildDedupeInstruction(
  startTimeBeijing: string | null,
): string {
  const start = startTimeBeijing ?? "未知（以文件开始时间为准）";
  return (
    `导入前先查重：在 iGPSport 记录列表里找同时满足四项的已有记录——` +
    `同日期、开始时间与本条开始时间（${start}）相差 ≤1 分钟（精确到分钟比对）、` +
    `距离差 ≤0.05 km、时长差 ≤5 秒。四项全满足才判为重复：不要重复导入，` +
    `直接按成功回写，并附那条已有记录的详情链接。开始时间相差超过 1 分钟的，` +
    `即使日期/距离/时长接近也不是重复（可能是同日另一条相近路线），照常导入。`
  );
}

export type UploadFailureDecision = "retry" | "final" | "ignore";

export interface UploadSuccessPlan {
  kind: "first" | "duplicate" | "ignore";
  /** Only a first success stamps a completion instant. A duplicate
   * keeps the stored instant exactly, including a legacy null. */
  uploadedAt: Date | null;
  detailUrl: string | null;
  /** Only the first accepted result may write completion fields. */
  shouldUpdate: boolean;
  shouldNotify: boolean;
}

/** Success writeback caliber (FUN-07): the first in-flight success is
 * the import fact. Later success reports cannot move uploadedAt,
 * replace an existing detail link, or dispatch another notice. */
export function uploadSuccessPlan(
  state: {
    status: string;
    uploadedAt: Date | null;
    detailUrl: string | null;
  },
  reportedDetailUrl: string | undefined,
  now: Date,
): UploadSuccessPlan {
  if (state.status === "uploaded") {
    return {
      kind: "duplicate",
      uploadedAt: state.uploadedAt,
      detailUrl: state.detailUrl,
      shouldUpdate: false,
      shouldNotify: false,
    };
  }
  if (state.status !== "uploading") {
    return {
      kind: "ignore",
      uploadedAt: state.uploadedAt,
      detailUrl: state.detailUrl,
      shouldUpdate: false,
      shouldNotify: false,
    };
  }
  return {
    kind: "first",
    uploadedAt: now,
    detailUrl: reportedDetailUrl ?? null,
    shouldUpdate: true,
    shouldNotify: true,
  };
}

// Failure rule: the first failed import is retried automatically once;
// a failure after that retry is final (upload_failed + WeChat notice).
// Reports for records that are not in flight (already uploaded,
// cancelled, deleted, already final) never trigger a retry.
export function uploadFailureDecision(
  status: string,
  uploadRetryCount: number,
): UploadFailureDecision {
  if (status !== "uploading") return "ignore";
  return uploadRetryCount < 1 ? "retry" : "final";
}

export interface UploadFailureDeps {
  // GPS hard gate before the automatic retry. On failure the caller
  // has already parked the record; the flow only notifies.
  gpsGate: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  // Increment the retry count and dispatch the retry import task.
  dispatchRetry: () => Promise<{ dispatched: boolean; message: string }>;
  // Stop the record in upload_failed with this error text.
  markFinal: (error: string) => Promise<void>;
  // Dispatch the WeChat failure notice.
  notify: (error: string) => Promise<void>;
}

export interface UploadFailureOutcome {
  outcome: "retry" | "final" | "ignore";
  message: string;
}

// The failure orchestration behind reportUploadResult, with dispatch
// and notification injected so the whole sequence (first failure ->
// one automatic retry -> second failure -> final + WeChat) can be
// exercised in tests with fakes instead of a real import / message.
export async function handleUploadFailure(
  state: { status: string; uploadRetryCount: number },
  error: string,
  deps: UploadFailureDeps,
): Promise<UploadFailureOutcome> {
  const decision = uploadFailureDecision(state.status, state.uploadRetryCount);
  if (decision === "ignore") {
    return {
      outcome: "ignore",
      message: `记录当前状态是 ${state.status}，不在导入中，这次失败回写不触发重试。`,
    };
  }
  if (decision === "retry") {
    const gps = await deps.gpsGate();
    if (!gps.ok) {
      await deps.notify(gps.reason);
      return {
        outcome: "final",
        message: `GPS 硬校验不通过，不自动重试，已停待确认并派发微信通知：${gps.reason}`,
      };
    }
    const retry = await deps.dispatchRetry();
    if (!retry.dispatched) {
      const combined = `首次导入失败（${error}）；自动重试派发失败：${retry.message}`;
      await deps.markFinal(combined);
      await deps.notify(`首次导入失败（${error}）；自动重试派发失败`);
      return {
        outcome: "final",
        message: "自动重试派发失败，已停上传失败并派发微信通知。",
      };
    }
    return {
      outcome: "retry",
      message: `首次导入失败（${error}），已自动重试第 1 次。`,
    };
  }
  await deps.markFinal(error);
  await deps.notify(error);
  return {
    outcome: "final",
    message: `自动重试后仍失败（${error}），已停上传失败并派发微信通知。`,
  };
}
