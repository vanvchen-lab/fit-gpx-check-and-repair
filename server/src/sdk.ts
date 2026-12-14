// Second-opinion validation with Garmin's official FIT JavaScript SDK
// (@garmin/fitsdk). Decode-only: the corrected file produced by the
// surgical byte fix in fit.ts is never re-encoded with the SDK, because
// re-encoding would drop unknown/developer fields.
//
// The SDK result is merged into the report as one check item
// ("官方 SDK 校验") plus a structured sdkCheck block. A decode failure or
// a key-field mismatch fails the verdict, which holds the record in
// pending_confirm instead of the upload queue. If the SDK itself throws
// unexpectedly the check is labelled 未完成 (unavailable) and the original
// verdict/queue decision is left untouched — never a fake pass.

import { Decoder, Stream } from "@garmin/fitsdk";
import type { FitReport, SdkCheck } from "./fit";

// Keep in sync with package.json; shown in the UI as evidence.
export const SDK_VERSION = "21.223.0";

function round(v: number, digits = 2): number {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

// Own summary start time is "2026/12/12 03:11:00 UTC".
function ownStartEpochMs(startTimeUtc: string | null): number | null {
  if (!startTimeUtc) return null;
  const m = startTimeUtc.match(
    /(\d{4})\/(\d{2})\/(\d{2})[ ](\d{2}):(\d{2}):(\d{2})/,
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
  );
}

export function runSdkCheck(
  bytes: Uint8Array,
  report: FitReport,
  readOnlyBackfill: boolean,
): SdkCheck {
  const base: SdkCheck = {
    status: "unavailable",
    sdkVersion: SDK_VERSION,
    profileVersion: null,
    isFit: null,
    integrityOk: null,
    decodeErrorCount: 0,
    decodeErrors: [],
    comparisons: [],
    mismatches: [],
    checkedAt: new Date().toISOString(),
    readOnlyBackfill,
  };
  try {
    const stream = Stream.fromByteArray(Array.from(bytes));
    const decoder = new Decoder(stream);
    base.isFit = decoder.isFIT();
    base.integrityOk = decoder.checkIntegrity();
    // Compare raw product numbers across manufacturers, including Garmin
    // models that the SDK otherwise converts to a symbolic enum name.
    const { messages, errors, profileVersion } = decoder.read({ convertTypesToStrings: false });
    base.profileVersion = profileVersion
      ? `${profileVersion.major}.${profileVersion.minor}`
      : null;
    base.decodeErrorCount = errors.length;
    base.decodeErrors = errors
      .slice(0, 5)
      .map((e) => (e instanceof Error ? e.message : String(e)));

    const summary = report.summary;
    const comparisons: string[] = [];
    const mismatches: string[] = [];
    const compare = (
      label: string,
      own: string,
      sdk: string,
      ok: boolean | null,
    ) => {
      comparisons.push(`${label}：自有解析 ${own} / SDK ${sdk}`);
      if (ok === false) mismatches.push(`${label}不一致（自有 ${own}，SDK ${sdk}）`);
    };

    // Device identity: file_id first, then primary device_info.
    const fileId = messages.fileIdMesgs?.[0] as
      | Record<string, unknown>
      | undefined;
    const deviceInfos = (messages.deviceInfoMesgs ?? []) as Record<
      string,
      unknown
    >[];
    const primaryDevices = deviceInfos.filter(d => d.deviceIndex === 0);
    const identities = [fileId, ...primaryDevices];
    const sdkProductName = identities.map(d => asString(d?.productName)).find(v => v !== null) ?? null;
    const sdkProductNum = identities.map(d =>
      asNumber(d?.product) ?? asNumber(d?.garminProduct) ?? asNumber(d?.faveroProduct)
    ).find(v => v !== null) ?? null;
    compare(
      "设备名",
      summary.deviceNameAfter ?? "文件未带",
      sdkProductName ?? "文件未带",
      summary.deviceNameAfter === null || sdkProductName === null
        ? null
        : summary.deviceNameAfter === sdkProductName,
    );
    compare(
      "产品编号",
      summary.garminProduct === null ? "文件未带" : String(summary.garminProduct),
      sdkProductNum === null ? "文件未带" : String(sdkProductNum),
      summary.garminProduct === null ? null : sdkProductNum === summary.garminProduct,
    );

    // Session totals.
    const session = messages.sessionMesgs?.[0] as
      | Record<string, unknown>
      | undefined;
    const sdkDistanceM = asNumber(session?.totalDistance);
    compare(
      "距离",
      summary.distanceKm === null ? "—" : `${summary.distanceKm} km`,
      sdkDistanceM === null ? "—" : `${round(sdkDistanceM / 1000, 2)} km`,
      summary.distanceKm === null || sdkDistanceM === null
        ? null
        : Math.abs(summary.distanceKm * 1000 - sdkDistanceM) <=
            Math.max(20, sdkDistanceM * 0.001),
    );
    const sdkTimerSec = asNumber(session?.totalTimerTime);
    compare(
      "计时时长",
      summary.timerSec === null ? "—" : `${summary.timerSec} 秒`,
      sdkTimerSec === null ? "—" : `${round(sdkTimerSec, 0)} 秒`,
      summary.timerSec === null || sdkTimerSec === null
        ? null
        : Math.abs(summary.timerSec - sdkTimerSec) <= 2,
    );
    const sdkAvgSpeedMs =
      asNumber(session?.enhancedAvgSpeed) ?? asNumber(session?.avgSpeed);
    compare(
      "均速",
      summary.avgSpeedKmh === null ? "—" : `${summary.avgSpeedKmh} km/h`,
      sdkAvgSpeedMs === null ? "—" : `${round(sdkAvgSpeedMs * 3.6, 1)} km/h`,
      summary.avgSpeedKmh === null || sdkAvgSpeedMs === null
        ? null
        : Math.abs(summary.avgSpeedKmh - sdkAvgSpeedMs * 3.6) <= 0.3,
    );

    // Record count and start time.
    const sdkRecordCount = messages.recordMesgs?.length ?? 0;
    const recordDiff = Math.abs(sdkRecordCount - summary.recordCount);
    compare(
      "record 条数",
      String(summary.recordCount),
      String(sdkRecordCount),
      recordDiff === 0
        ? true
        : recordDiff <= Math.max(2, summary.recordCount * 0.005)
          ? null
          : false,
    );
    if (recordDiff > 0 && recordDiff <= Math.max(2, summary.recordCount * 0.005)) {
      comparisons.push(
        `record 条数差 ${recordDiff} 条在容忍内（无时间戳记录口径差异），只标注`,
      );
    }
    const sdkStart = session?.startTime;
    const sdkStartMs =
      sdkStart instanceof Date ? sdkStart.getTime() : null;
    const ownStartMs = ownStartEpochMs(summary.startTimeUtc);
    compare(
      "开始时间",
      summary.startTimeUtc ?? "—",
      sdkStartMs === null
        ? "—"
        : `${new Date(sdkStartMs).toISOString().replace("T", " ").slice(0, 19)} UTC`,
      ownStartMs === null || sdkStartMs === null
        ? null
        : Math.abs(ownStartMs - sdkStartMs) <= 2000,
    );

    base.comparisons = comparisons;
    base.mismatches = mismatches;

    if (base.isFit === false) {
      base.status = "fail";
      base.mismatches = ["SDK 判定这不是 FIT 文件（isFIT=false）", ...mismatches];
    } else if (base.integrityOk === false) {
      base.status = "fail";
      base.mismatches = [
        "SDK 完整性校验不通过（checkIntegrity=false：文件大小或 CRC 对不上）",
        ...mismatches,
      ];
    } else if (mismatches.length > 0) {
      base.status = "fail";
    } else if (errors.length > 0) {
      base.status = "warn";
    } else {
      base.status = "pass";
    }
    return base;
  } catch (e) {
    // SDK itself unavailable/broken: say so, keep the original verdict.
    base.status = "unavailable";
    base.decodeErrors = [
      `SDK 校验未完成：${e instanceof Error ? e.message : String(e)}`,
    ];
    return base;
  }
}

// Merge an SDK check into a report: replaces any previous SDK check item,
// recomputes verdictReasons, and fails the verdict on SDK failure (which
// holds the record in pending_confirm via the existing status logic).
// "unavailable" never changes the verdict.
export function withSdkCheck(report: FitReport, sdk: SdkCheck): FitReport {
  const status =
    sdk.status === "pass"
      ? ("pass" as const)
      : sdk.status === "fail"
        ? ("fail" as const)
        : ("warn" as const);
  const evidence =
    sdk.status === "unavailable"
      ? `官方 SDK 校验未完成（@garmin/fitsdk ${sdk.sdkVersion}）：${sdk.decodeErrors[0] ?? "SDK 异常"}。原有判定不变，文件未受影响。`
      : `佳明官方 SDK @garmin/fitsdk ${sdk.sdkVersion} 解码当前文件：isFIT=${sdk.isFit}，checkIntegrity=${sdk.integrityOk}，解码错误 ${sdk.decodeErrorCount} 个，关键字段交叉核对 ${sdk.comparisons.length} 项${sdk.mismatches.length > 0 ? `，不一致 ${sdk.mismatches.length} 项` : "全部一致"}。`;
  const checks = [
    ...report.checks.filter((c) => c.id !== "sdk"),
    {
      id: "sdk",
      title: "官方 SDK 校验",
      status,
      evidence,
      details: [
        ...sdk.comparisons,
        ...(sdk.profileVersion
          ? [`文件 profile 版本 ${sdk.profileVersion}`]
          : []),
        ...sdk.decodeErrors.map((e) => `SDK 解码错误：${e}`),
        ...(sdk.readOnlyBackfill
          ? ["本次为打开详情时的只读补校验，未改变这条记录的队列状态"]
          : []),
      ],
      problems:
        sdk.status === "fail"
          ? sdk.mismatches
          : sdk.status === "warn"
            ? [`SDK 解码有 ${sdk.decodeErrorCount} 个错误（完整性与关键字段仍一致），只警告不拦`]
            : sdk.status === "unavailable"
              ? ["SDK 校验未完成，不能当作已通过；原有判定与队列不变"]
              : [],
      gate: sdk.status === "fail",
    },
  ];
  const verdict =
    sdk.status === "fail"
      ? ("fail" as const)
      : sdk.status === "warn" && report.verdict === "pass"
        ? ("warn" as const)
        : report.verdict;
  const verdictReasons = checks
    .filter((c) => c.status !== "pass")
    .map(
      (c) =>
        `${c.title}${c.status === "fail" ? "不通过" : "警告"}：${c.problems.length > 0 ? c.problems.join("；") : c.evidence}`,
    );
  return { ...report, sdkCheck: sdk, checks, verdict, verdictReasons };
}

export function analyzeWithSdk(
  report: FitReport,
  correctedBytes: Uint8Array | null,
  fallbackBytes: Uint8Array,
): FitReport {
  const sdk = runSdkCheck(correctedBytes ?? fallbackBytes, report, false);
  return withSdkCheck(report, sdk);
}
