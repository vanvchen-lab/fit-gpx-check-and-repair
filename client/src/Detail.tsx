import { dueText, noticeStatus } from "./queueState";
import { connected, fieldChanged } from "./presentation";
// Record detail view: summary, official Garmin SDK cross-check panel,
// GPS track map (Meta map control, grade-coloured segments) and a uPlot
// time-series chart. Scrubbing the chart moves the map cursor (debounced,
// because the map control remounts when its places change); tapping a
// waypoint dot on the map moves the chart cursor back. Every shipped
// point is a real record sample, so readouts are true sample values even
// when the series was downsampled for display.

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { MapViewer } from "@hatch/space-sdk/map";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { api, type ApiResponse } from "./api";
import { formatCountdown, isFutureActivityEnd } from "./format";
import { activeAppliedRepairs, isAutoMisuseEntry } from "./repairState";
import {
  currentVerdict,
  deliveryStage,
  deliveryStatusLabel,
} from "../../server/src/deliveryRules";
import { resolveCursorIndex, latestRecord, cursorPosition, type CursorSample } from "./firstBatchState";
import {
checkCategory, issueGroups, missingCoverage,
checkSummaryText,
filterRowCount,
planSummaryText,
summarizeReport,
unfixableCheckReason,
type ReportFilter,
type ReportSummary,
} from "./reportSummary";

type DetailData = ApiResponse<typeof api, "getRecordDetail">;
type DetailRecord = DetailData["record"];
type Track = NonNullable<DetailData["track"]>;
type TrackPoint = Track["points"][number];
type SdkCheck = NonNullable<DetailRecord["report"]["sdkCheck"]>;
type GpsCheck = NonNullable<DetailRecord["report"]["gpsCheck"]>;
type WeatherInfo = NonNullable<DetailRecord["report"]["weather"]>;

type MetricKey = "speedKmh" | "power" | "hr" | "grade" | "altitude";
const METRICS: { key: MetricKey; label: string; unit: string; color: string }[] = [
  { key: "speedKmh", label: "速度", unit: "km/h", color: "#2f7fd0" },
  { key: "power", label: "功率", unit: "W", color: "#8b5cf6" },
  { key: "hr", label: "心率", unit: "bpm", color: "#d23b2e" },
  { key: "grade", label: "坡度", unit: "%", color: "#e08a00" },
  { key: "altitude", label: "海拔", unit: "m", color: "#4c9a2a" },
];

const GRADE_CATS = [
  { key: "down", label: "下坡 <-2%", color: "#2f7fd0" },
  { key: "flat", label: "平路 -2~2%", color: "#4c9a2a" },
  { key: "gentle", label: "缓坡 2~6%", color: "#e08a00" },
  { key: "steep", label: "陡坡 >6%", color: "#d23b2e" },
  { key: "unknown", label: "无坡度", color: "#8a8f98" },
] as const;

function gradeLabel(track: Track) {
  return track.gradeSource === "derived" ? "海拔推算坡度" : track.gradeSource === "recorded" ? "记录坡度" : "无坡度";
}

function gradeCat(grade: number | null): string {
  if (grade === null) return "unknown";
  if (grade < -2) return "down";
  if (grade <= 2) return "flat";
  if (grade <= 6) return "gentle";
  return "steep";
}

function fmtDuration(sec: number | null): string {
  if (sec === null) return "—";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

function num(v: number | null, suffix = ""): string {
  return v === null ? "—" : `${v}${suffix}`;
}

function fixedNum(v: number | null, digits: number, signed = false): string {
  if (v === null) return "—";
  const text = v.toFixed(digits);
  return signed && v > 0 ? `+${text}` : text;
}

export function RecordDetail({
  recordId,
  onBack,
  onOpenRepairPlan,
  onHandover,
  handoverPending = false,
  handoverMessage = "",
  handoverError = "",
  recheckPreservedSchedule = false,
  onEvidence,
  listRecord, serverNow,
  meterSection,
  repairSection,
}: {
  recordId: number;
  onBack: () => void;
  // Opens the existing repair plan inside repairSection (owned by
  // App's RecordCard) and scrolls to it. The buttons in the report at
  // the top are only entry points — ticking, repairing and undo all
  // stay in that original section, with identical logic.
  onOpenRepairPlan?: () => void;
  // The same startUpload handover the 处理与修复 section runs, offered
  // next to the problems so confirming does not mean scrolling past
  // the map and curve first. Conditions mirror that section's CTA.
  onHandover?: () => void;
  handoverPending?: boolean;
  handoverMessage?: string;
  handoverError?: string;
  recheckPreservedSchedule?: boolean;
  onEvidence: (record: DetailRecord) => void;
  serverNow?: number | undefined;
  listRecord?: Pick<DetailRecord, "id" | "version" | "updatedAt"> | undefined;
  // Render props, not prebuilt nodes: the meter and processing
  // sections must use this detail read's instant GPS/SDK report, not
  // a possibly older list copy.
  meterSection?: (record: DetailRecord) => ReactNode;
  repairSection?: (record: DetailRecord) => ReactNode;
}) {
  const issuesRef = useRef<HTMLElement>(null);
  const query = useQuery({
    queryKey: ["record-detail", recordId],
    queryFn: () => api.getRecordDetail({ id: recordId }),
    // Reopening the same record shortly after reuses the detail read;
    // repair/undo/recheck/handover explicitly invalidate this key.
    staleTime: 60000,
  });
  const [metric, setMetric] = useState<MetricKey>("speedKmh");
  // Cursor identity is the source sample (TrackPoint.i), not the
  // downsampled array position. Repair/undo/recheck can change which
  // neighbours are shown; the same sample is found again, with the
  // nearest elapsed sample only if that source sample disappeared.
  const [cursorSample, setCursorSample] = useState<CursorSample | null>(null);

  const data = query.data;
  const newerList = !!data && latestRecord(data.record, listRecord) !== data.record;
  const record = newerList ? undefined : data?.record;
  const evidenceRef = useRef(onEvidence);
  evidenceRef.current = onEvidence;
  useEffect(() => {
    if (data?.record && !query.isFetching && !query.isError) evidenceRef.current(data.record);
  }, [data?.record, query.isFetching, query.isError]);

  const { refetch } = query;
  useEffect(() => {
    if (newerList) void refetch();
  }, [newerList, listRecord?.updatedAt, refetch]);
  const track = newerList || query.isError ? null : data?.track ?? null;
  const points = useMemo(() => track?.points ?? [], [track]);
  const effectiveCursorIdx = useMemo(
    () => resolveCursorIndex(points, cursorSample, recordId),
    [cursorSample, points, recordId],
  );
  const cursor =
    effectiveCursorIdx === null ? null : (points[effectiveCursorIdx] ?? null);
  const selectCursor = useCallback(
    (idx: number) => {
      const point = points[idx];
      if (!point) return;
      setCursorSample({ recordId, i: point.i, elapsedSec: point.elapsedSec });
    },
    [points, recordId],
  );
  // The map control remounts when its places change. Keep the chart
  // readout immediate, but only hand a new cursor to the map after the
  // finger pauses, instead of remounting it throughout a scrub.
  const [mapCursorIdx, setMapCursorIdx] = useState<number | null>(0);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setMapCursorIdx(effectiveCursorIdx),
      450,
    );
    return () => window.clearTimeout(timer);
  }, [effectiveCursorIdx]);
  const locate = useCallback((idx: number) => {
    selectCursor(idx);
    setMapCursorIdx(idx);
  }, [selectCursor]);

  return (
    <div>
      <button
        type="button"
        aria-label="返回记录列表"
        className="ios-card mt-4 min-h-11 rounded-full px-4 py-2 text-sm font-bold"
        style={{
          background: "var(--surface)",
          color: "var(--text)",
          border: "1px solid var(--border)",
        }}
        onClick={onBack}
      >
        ← 返回列表
      </button>

      {(query.isPending || (newerList && query.isFetching)) && (
        <p className="py-10 text-center text-sm text-[var(--dim)]">
          正在读取轨迹并补跑官方 SDK 校验…
        </p>
      )}
      {(query.isError || (newerList && !query.isFetching)) && (
        <div
          className="mt-3 rounded-[var(--radius)] p-4 text-sm"
          style={{ background: "var(--bad-bg)", color: "var(--bad)" }}
        >
          详情加载失败：
          {query.error instanceof Error ? query.error.message : "列表已有新版本，请重新读取"}
          <button
            type="button"
            aria-label="重试加载详情"
            className="ml-3 font-semibold underline"
            onClick={() => query.refetch()}
          >
            重试
          </button>
        </div>
      )}

      {record && (
        <>
          <header className="mt-4">
            <h2 className="break-all text-[26px] font-bold leading-tight tracking-tight" title={record.originalFilename}>
              {record.originalFilename}
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {record.summary.startTimeBeijing ?? "开始时间未知"}
              {record.summary.sportName ? ` · ${record.summary.sportName}` : ""}
              {record.version > 1 ? ` · 修复版 v${record.version}` : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <StatusBadge kind={record.status === "uploaded" ? "ok" : record.status === "upload_failed" ? "bad" : record.status === "cancelled" ? "dim" : "warn"}>
                {statusLabel(record)}
              </StatusBadge>
              <StatusBadge kind="dim">
                <span className="break-all">{record.report.simChanges.length ? "历史版本 · " : ""}
                  {record.summary.deviceNameAfter || (record.summary.garminProduct != null
                    ? `产品编号 ${record.summary.garminProduct}` : "未记录设备名")}
                </span>
              </StatusBadge>
            </div>
          </header>

          {/* Conclusion first (user rule 2026-12-13): verdict, whether
              anything needs repairing, and the problems themselves
              come before the map and curve, so the first screen
              answers "有没有要修的" without scrolling through text.
              Map, stats, status progress, curve, meter section and
              the original 处理与修复 section all stay below. */}
          <ChecksSummary
            key={record.id}
            record={record}
            issuesRef={issuesRef}
            onOpenRepairPlan={onOpenRepairPlan}
            onHandover={onHandover}
            handoverPending={handoverPending}
            handoverMessage={handoverMessage}
            handoverError={handoverError}
            recheckPreservedSchedule={recheckPreservedSchedule}
          />

          {query.isFetching && data && <p role="status">正在更新轨迹与检查证据…</p>}
          {!query.isFetching && !query.isError && (newerList || data?.trackError) && (
            <p
              className="mt-3 rounded-lg px-3 py-2 text-sm"
              style={{ background: "var(--warn-bg)", color: "var(--warn)" }}
            >
              {newerList ? "轨迹证据尚未同步" : data?.trackError}
              <button type="button" className="ml-2 underline" onClick={() => void refetch()}>重试</button>
            </p>
          )}

          {track && (
            <>
              {track.hasGps ? (
                <TrackMap
                  track={track}
                  cursorIdx={mapCursorIdx}
                  onPick={locate}
                />
              ) : (
                <div
                  className="mt-3 rounded-[var(--radius)] p-5 text-center"
                  style={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <p className="text-sm font-bold">无 GPS 轨迹</p>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    这条记录没有有效的经纬度采样（{track.gpsPointCount}{" "}
                    个 GPS 点），不编造轨迹；下面的速度/功率/心率/坡度/海拔曲线照常可用。
                  </p>
                </div>
              )}

          <dl
            aria-label="关键数据"
            className="ios-card mt-3 grid grid-cols-3 gap-x-2 gap-y-4 rounded-[24px] px-4 py-4"
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
            }}
          >
            <Stat label="距离 km" value={num(record.summary.distanceKm)} />
            <Stat label="时长" value={fmtDuration(record.summary.timerSec)} />
            <Stat label="均速 km/h" value={num(record.summary.avgSpeedKmh)} />
            <Stat label="爬升 m" value={num(record.summary.ascentM)} />
            <Stat label="平均功率 W" value={num(record.summary.avgPower)} />
            <Stat label="平均心率 bpm" value={num(record.summary.avgHr)} />
          </dl>

              <StatusProgress serverNow={serverNow} record={record} />

              {/* Issue shortcut (user rule 2026-12-12): directly above
                  the track curve, right after the status/countdown
                  card, so problems can be handled first without
                  scrolling past data that already passed. In-flow, not
                  an overlay; everything below stays as it was. */}
              <IssueShortcut
                record={record}
                onOpenRepairPlan={onOpenRepairPlan}
                onViewIssues={() => scrollToElement(issuesRef.current)}
              />

              <section aria-label="轨迹曲线" className="mt-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-xl font-bold">轨迹曲线</h2>
                  <p className="text-xs text-[var(--dim)]">
                    {gradeLabel(track)} · {track.totalPoints} 点{track.repairedPointCount > 0 ? ` · 修复点 ${track.repairedPointCount} 个` : ""}
                  </p>
                </div>
                <details className="mt-1">
                  <summary aria-label="查看轨迹采样说明" className="cursor-pointer text-xs font-semibold text-[var(--dim)]">采样说明</summary>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    {track.downsampled ? `图表与轨迹降采样显示 ${track.shownPoints} 点，均为真实采样点，位置取真实采样。` : "全部采样点均已显示。"}
                    {track.repairedPointCount > 0 ? "空心圈只标记当前指标相对上一版的变化。" : ""}
                  </p>
                </details>
              {track.capped && <p className="text-xs text-[var(--warn)]">边界点过多，概览只显示部分采样与修复点。GPS 断段仍分开。</p>}
              {track.duplicateSeconds && <SamplingNote evidence={track.duplicateSeconds} />}
              {track.gradeSource === "derived" && <p className="mt-1 text-xs text-[var(--dim)]">坡度由海拔推算，仅作展示与检查，不写回 FIT。</p>}
              {cursor && (
                <div
                  aria-label={`当前定位点数据：时间 ${fmtDuration(cursor.elapsedSec)}，里程 ${cursor.km === null ? "缺失" : `${cursor.km.toFixed(2)} 公里`}，速度 ${fixedNum(cursor.speedKmh, 1)} 公里每小时，功率 ${fixedNum(cursor.power, 0)} 瓦，心率 ${fixedNum(cursor.hr, 0)}，坡度 ${fixedNum(cursor.grade, 1, true)}%，海拔 ${fixedNum(cursor.altitude, 1)} 米，踏频 ${fixedNum(cursor.cadence, 0)}`}
                  className="mt-3 min-w-0 rounded-[var(--radius)] px-3 py-3"
                  style={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <dl className="grid grid-cols-2 gap-2">
                    {[
                      { label: "时间", value: fmtDuration(cursor.elapsedSec), unit: "" },
                      {
                        label: "里程",
                        value: cursor.km === null ? "—" : cursor.km.toFixed(2),
                        unit: "km",
                      },
                    ].map((cell) => (
                      <div
                        key={cell.label}
                        className="flex h-[54px] min-w-0 flex-col justify-center rounded-xl px-3"
                        style={{ background: "var(--surface-alt)" }}
                      >
                        <dd className="truncate text-lg font-bold leading-tight tabular-nums">
                          {cell.value}
                          {cell.unit && <span className="ml-1 text-[11px] font-semibold text-[var(--dim)]">{cell.unit}</span>}
                        </dd>
                        <dt className="text-[11px] font-semibold text-[var(--dim)]">{cell.label}</dt>
                      </div>
                    ))}
                  </dl>
                  <dl className="mt-2 grid grid-cols-3 gap-2">
                    {[
                      { key: "speedKmh", label: "速度", value: fixedNum(cursor.speedKmh, 1), unit: "km/h" },
                      { key: "power", label: "功率", value: fixedNum(cursor.power, 0), unit: "W" },
                      { key: "hr", label: "心率", value: fixedNum(cursor.hr, 0), unit: "bpm" },
                      { key: "grade", label: track.gradeSource === "derived" ? "推算坡度" : "坡度", value: fixedNum(cursor.grade, 1, true), unit: "%" },
                      { key: "altitude", label: "海拔", value: fixedNum(cursor.altitude, 1), unit: "m" },
                      { key: "cadence", label: "踏频", value: fixedNum(cursor.cadence, 0), unit: "rpm" },
                    ].map((cell) => {
                      const active = metric === cell.key;
                      const color = METRICS.find((item) => item.key === cell.key)?.color;
                      return (
                        <div
                          key={cell.key}
                          className="flex h-[60px] min-w-0 flex-col justify-center rounded-xl px-2.5"
                          style={{
                            background: active ? "var(--surface-alt)" : "var(--surface)",
                            border: `1.5px solid ${active && color ? color : "var(--border)"}`,
                          }}
                        >
                          <dd className="truncate text-[17px] font-bold leading-tight tabular-nums">
                            {cell.value}
                            <span className="ml-0.5 text-[10px] font-semibold text-[var(--dim)]">{cell.unit}</span>
                          </dd>
                          <dt className="truncate text-[11px] font-semibold text-[var(--dim)]">
                            {cell.label}{active ? " · 当前曲线" : ""}
                          </dt>
                        </div>
                      );
                    })}
                  </dl>
                  <p className="mt-2 min-h-5 truncate text-xs font-semibold text-[var(--dim)]">
                    {[
                      cursor.repaired ? "较上一版修改 · " + cursor.repairedFields.map(f => ({hr:"心率",speed:"速度",power:"功率",grade:"坡度",cadence:"踏频"})[f]).join("、") : "真实采样点",
                      track.hasGps && cursor.lat === null ? "此刻无 GPS" : "",
                    ].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
                    {track.hasGps
                      ? "在曲线上左右滑动定位，地图上的「当前」点会同步移动；点地图轨迹上的小圆点可反向定位曲线。"
                      : "在曲线上左右滑动定位，读数随定位点同步更新。"}
                  </p>
                </div>
              )}

              <div
                className="mt-3 flex flex-wrap gap-2"
                role="group"
                aria-label="曲线指标切换"
              >
                {METRICS.map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    aria-label={`曲线显示${m.label}`}
                    aria-pressed={metric === m.key}
                    className="rounded-full px-3.5 py-1.5 text-sm font-medium"
                    style={
                      metric === m.key
                        ? { background: m.color, color: "#fff" }
                        : {
                            background: "var(--surface)",
                            color: "var(--dim)",
                            border: "1px solid var(--border)",
                          }
                    }
                    onClick={() => setMetric(m.key)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <TrackChart
                points={points}
                metric={metric}
                cursorIdx={effectiveCursorIdx}
                onCursor={selectCursor}
                onCommit={locate}
              />
              {effectiveCursorIdx !== null && (
                <div className="flex items-center justify-between gap-2 text-sm">
                  <button type="button" className="px-2 font-semibold disabled:opacity-40" disabled={!effectiveCursorIdx} onClick={() => locate(effectiveCursorIdx-1)}>‹ 上一采样</button>
                  <span className="text-xs tabular-nums" aria-live="polite">{fmtDuration(cursor?.elapsedSec ?? null)}
                    {cursor && cursor.secondCount > 1 && <span className="block">同秒第 {cursor.secondIndex}/{cursor.secondCount} 点</span>}
                  </span>
                  <button type="button" className="px-2 font-semibold disabled:opacity-40" disabled={effectiveCursorIdx >= points.length-1} onClick={() => locate(effectiveCursorIdx+1)}>下一采样 ›</button>
                </div>
              )}
              </section>
            </>
          )}

          {!track && (
            <>
              {statsFallback(record)}
              <StatusProgress serverNow={serverNow} record={record} />
              <IssueShortcut
                record={record}
                onOpenRepairPlan={onOpenRepairPlan}
                onViewIssues={() => scrollToElement(issuesRef.current)}
              />
            </>
          )}

          {track?.coverageLimited && <p role="note" className="mt-3 text-sm text-[var(--warn)]">
            逐米统计仅覆盖起始里程后的约 500 公里，其余里程未参与逐米统计。
          </p>}
          {meterSection?.(record)}
          {repairSection?.(record)}
        </>
      )}
    </div>
  );
}

function statusLabel(record: DetailRecord): string {
  return deliveryStatusLabel(record);
}

type BadgeKind = "ok" | "warn" | "bad" | "dim" | "info";

const BADGE_STYLES: Record<BadgeKind, { color: string; background: string }> = {
  ok: { color: "var(--ok)", background: "var(--ok-bg)" },
  warn: { color: "var(--warn)", background: "var(--warn-bg)" },
  bad: { color: "var(--bad)", background: "var(--bad-bg)" },
  dim: { color: "var(--dim)", background: "var(--surface-alt)" },
  info: { color: "var(--info)", background: "var(--info-bg)" },
};

function StatusBadge({
  kind,
  children,
}: {
  kind: BadgeKind;
  children: ReactNode;
}) {
  const style = BADGE_STYLES[kind];
  return (
    <span className="inline-flex max-w-full items-center rounded-full px-2.5 py-1 text-xs font-bold" style={style}>
      {children}
    </span>
  );
}

function StatusProgress({ record, serverNow }: { serverNow: number | undefined; record: DetailRecord }) {
  const applied = activeAppliedRepairs(record.repairLog);
  const verdict = currentVerdict(record);
  const stage = deliveryStage(record);
  const repaired =
    applied.length > 0 ||
    (verdict === "pass" && record.report.repairPlan.length === 0);
  const delivered =
    record.handedOverAt !== null ||
    record.status === "uploading" ||
    record.status === "uploaded" ||
    record.status === "upload_failed";
  const handedScheduled =
    record.status === "scheduled" &&
    record.handedOverAt !== null &&
    record.scheduledUploadAt !== null;
  const dispatched =
    record.status === "uploading" ||
    record.status === "uploaded" ||
    record.status === "upload_failed";
  const steps: { label: string; state: "done" | "current" | "todo" | "error"; note: string }[] = [
    { label: "文件", state: "done", note: "已收到" },
    {
      label: "检查",
      state: record.report.parseError ? "error" : "done",
      note: record.report.parseError ? "解析失败" : `${record.report.checks.length} 项`,
    },
    {
      label: "修复",
      state: repaired ? "done" : record.status === "cancelled" ? "todo" : "current",
      note: applied.length > 0 ? `${applied.length} 项` : repaired ? "无需修复" : "待决定",
    },
    {
      label: "交付",
      state: delivered ? "done" : record.status === "cancelled" ? "todo" : "current",
      note: delivered ? "已交付" : "未交付",
    },
    {
      label: "派发",
      state: dispatched
        ? "done"
        : stage === "waiting_redispatch" || handedScheduled
          ? "current"
          : "todo",
      note: dispatched
        ? "已派发"
        : stage === "waiting_redispatch"
          ? "等待重派"
          : handedScheduled
            ? "已定时"
            : "未派发",
    },
    {
      label: "导入",
      state:
        record.status === "uploaded"
          ? "done"
          : record.status === "upload_failed"
            ? "error"
            : record.status === "uploading"
              ? "current"
              : "todo",
      note:
        record.status === "uploaded"
          ? "已导入"
          : record.status === "upload_failed"
            ? "失败"
            : record.status === "uploading"
              ? "导入中"
              : "未开始",
    },
  ];
  const future = isFutureActivityEnd(record.report.summary.endTimeUtc);
  return (
    <section aria-label="状态进度" className="ios-card mt-3 rounded-[24px] px-4 py-4">
      <ol className="grid grid-cols-6 gap-1">
        {steps.map((step, index) => {
          const color =
            step.state === "done"
              ? "var(--ok)"
              : step.state === "error"
                ? "var(--bad)"
                : step.state === "current"
                  ? "var(--warn)"
                  : "var(--dim)";
          return (
            <li key={step.label} className="relative min-w-0 text-center">
              {index > 0 && (
                <span aria-hidden className="absolute right-1/2 top-3.5 h-0.5 w-full" style={{ background: step.state === "todo" ? "var(--border)" : color, opacity: 0.55 }} />
              )}
              <span
                aria-hidden
                className="relative z-10 mx-auto flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold"
                style={{
                  background: step.state === "todo" ? "var(--surface-alt)" : color,
                  color: step.state === "todo" ? "var(--dim)" : "var(--surface)",
                  border: `1px solid ${color}`,
                }}
              >
                {step.state === "done" ? "✓" : step.state === "error" ? "✕" : step.state === "current" ? "●" : "○"}
              </span>
              <span className="mt-1 block truncate text-[11px] font-bold sm:text-xs">{step.label}</span>
              <span className="block truncate text-[10px] text-[var(--dim)]">{step.note}</span>
            </li>
          );
        })}
      </ol>

      <div className="mt-3 border-t pt-3" style={{ borderColor: "var(--border)" }}>
        {handedScheduled && record.scheduledUploadAt ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-bold">已交付 · 已定时，尚未派发；北京时间 {record.scheduleTriggerBeijing ?? ""} 到点派发</p>
            <p className="text-lg font-bold tabular-nums">{dueText(record.scheduledUploadAt, serverNow) || (serverNow ? formatCountdown(new Date(record.scheduledUploadAt).getTime(),serverNow) : "等待同步")}</p>
          </div>
        ) : record.status === "scheduled" ? (
          <p role="alert" className="text-sm font-bold" style={{ color: "var(--warn)" }}>还没有交付，不会定时上传，也没有倒计时。</p>
        ) : record.status === "uploaded" ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold" style={{ color: "var(--ok)" }}>✓ 已导入 iGPSport</p>
            {record.detailUrl && (
              <a href={record.detailUrl} target="_blank" rel="noreferrer" aria-label="打开 iGPSport 详情" className="rounded-full px-4 py-2 text-sm font-bold" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>
                查看详情
              </a>
            )}
          </div>
        ) : record.status === "upload_failed" ? (
          <p role="alert" className="text-sm font-bold" style={{ color: "var(--bad)" }}>
            已交付 · 导入失败{record.uploadRetryCount > 0 ? `，已自动重试 ${record.uploadRetryCount} 次` : ""}；可在处理区重试。
          </p>
        ) : record.status === "uploading" ? (
          <p className="text-sm font-bold">已交付并已派发 · 导入中，尚未确认已导入；结果回写后显示详情链接。</p>
        ) : record.status === "cancelled" ? (
          <p className="text-sm font-bold text-[var(--dim)]">已取消，不会上传；文件和报告仍保留。</p>
        ) : record.status === "pending_upload" ? (
          <p className="text-sm font-bold">{stage === "waiting_redispatch" ? `等待重新派发：已经交付，但导入任务当前没有派发，也还没有导入。${record.uploadError ? ` ${record.uploadError}` : ""}` : "检查完成，等待你交付。"}</p>
        ) : (
          <p className="text-sm font-bold">等待你确认，不会自动定时或上传。</p>
        )}
        {future && (
          <p className="mt-1 text-xs font-semibold" style={{ color: "var(--warn)" }}>
            活动日期未到{record.report.weather && record.report.weather.status !== "not_added" ? "，天气是预报、不是实测" : ""}。
          </p>
        )}
        {record.scheduleError && !handedScheduled && record.status !== "cancelled" && (
          <p role="alert" className="mt-1 text-sm" style={{ color: "var(--warn)" }}>{record.scheduleError}</p>
        )}
        {record.status === "uploaded" && <p className="mt-2 text-xs break-words">
          微信 {noticeStatus(record.successWechatNotifiedAt, record.successWechatNotifyError)}
          {" · "}骑行空间旁聊 {noticeStatus(record.sideChatNotifiedAt, record.sideChatNotifyError)}
        </p>}
        {record.status === "upload_failed" && <p className="mt-2 text-xs break-words">
          微信 {noticeStatus(record.wechatNotifiedAt, record.wechatNotifyError)}
          {" · "}骑行空间旁聊 {noticeStatus(record.failureSideChatNotifiedAt, record.failureSideChatNotifyError)}
        </p>}
        <details className="mt-2">
          <summary aria-label="查看时间与通知详情" className="cursor-pointer text-xs font-bold text-[var(--dim)]">时间与通知详情</summary>
          <div className="mt-1.5 space-y-1 text-sm leading-relaxed text-[var(--dim)]">
            {(record.summary.endTimeBeijing || record.summary.endTimeLocal) && (
              <p>
                结束：{record.summary.endTimeLocal ? `当地 ${record.summary.endTimeLocal}${record.summary.endTimezone ? `（终点时区 ${record.summary.endTimezone}）` : record.summary.endTimezoneSource ? `（${record.summary.endTimezoneSource}）` : ""} · ` : ""}
                {record.summary.endTimeBeijing ?? ""}
                {record.summary.endTimeSource ? `（${record.summary.endTimeSource}）` : ""}
              </p>
            )}
            {handedScheduled && record.scheduleSource && (
              <p>定时依据：{record.scheduleSource}{record.scheduleCronId ? ` · 定时任务 ${record.scheduleCronId}` : ""}</p>
            )}
            {record.status === "upload_failed" && record.uploadError && <p>失败原因：{record.uploadError}</p>}
            <p>最高功率 {num(record.summary.maxPower, " W")} · 最高心率 {num(record.summary.maxHr, " bpm")} · 平均踏频 {num(record.summary.avgCadence, " rpm")} · 码表 {record.summary.deviceNameAfter ?? "文件未带"}{record.summary.garminProduct !== null ? `（产品编号 ${record.summary.garminProduct}）` : ""}</p>
          </div>
        </details>
      </div>
    </section>
  );
}

function statsFallback(record: DetailRecord) {
  return (
    <dl
      aria-label="关键数据"
      className="ios-card mt-3 grid grid-cols-3 gap-x-2 gap-y-4 rounded-[24px] px-4 py-4"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <Stat label="距离 km" value={num(record.summary.distanceKm)} />
      <Stat label="时长" value={fmtDuration(record.summary.timerSec)} />
      <Stat label="均速 km/h" value={num(record.summary.avgSpeedKmh)} />
      <Stat label="爬升 m" value={num(record.summary.ascentM)} />
      <Stat label="平均功率 W" value={num(record.summary.avgPower)} />
      <Stat label="平均心率 bpm" value={num(record.summary.avgHr)} />
    </dl>
  );
}

function GpsPanel({ gps }: { gps: GpsCheck }) {
  const kind =
    gps.status === "pass"
      ? { bg: "var(--ok-bg)", fg: "var(--ok)", label: "✓ GPS 轨迹未修改" }
      : gps.status === "fail"
        ? { bg: "var(--bad-bg)", fg: "var(--bad)", label: "✕ GPS 轨迹硬校验未通过，暂不能交付" }
        : { bg: "var(--warn-bg)", fg: "var(--warn)", label: "⚠ GPS 轨迹校验未完成" };
  return (
    <section
      aria-label="GPS 轨迹硬校验结果"
      className="mt-3 rounded-lg px-3 py-2.5"
      style={{ background: kind.bg, border: `1px solid ${kind.fg}` }}
    >
      <p className="text-sm font-bold" style={{ color: kind.fg }}>
        {kind.label}
        {gps.status === "pass" && gps.gpsPointCountBefore > 0
          ? `：${gps.gpsPointCountBefore} 点逐点一致`
          : ""}
      </p>
      <p className="mt-0.5 text-[13px]">{gps.evidence}</p>
      <p className="mt-0.5 font-mono text-[12px] text-[var(--dim)]">
        原文件哈希 {gps.beforeHash || "—"} · 当前文件哈希 {gps.afterHash || "—"} ·
        坐标最大偏差 {gps.maxCoordinateDeviationSemicircles} semicircles
      </p>
    </section>
  );
}

function WeatherPanel({
  weather,
  activityInFuture,
}: {
  weather: WeatherInfo;
  activityInFuture: boolean;
}) {
  const kind =
    weather.status === "not_added"
      ? { bg: "var(--warn-bg)", fg: "var(--warn)" }
      : { bg: "var(--ok-bg)", fg: "var(--ok)" };
  const fmtTime = (iso: string | null) =>
    iso ? `${iso.slice(5, 10)} ${iso.slice(11, 16)} UTC` : "";
  const headline =
    weather.status === "existing"
      ? `已有天气数据 ${weather.count} 条，未改动`
      : weather.status === "added"
        ? `已添加天气 ${weather.count} 条${weather.isForecast ? "（预报）" : ""}`
        : "天气未添加";
  return (
    <section
      aria-label="天气数据"
      className="mt-3 rounded-lg px-3 py-2.5"
      style={{ background: kind.bg, border: `1px solid ${kind.fg}` }}
    >
      <p className="text-sm font-bold" style={{ color: kind.fg }}>
        天气：{headline}
        {weather.tempMinC !== null
          ? ` · ${weather.tempMinC}–${weather.tempMaxC}°C`
          : ""}
        {weather.conditions.length > 0
          ? ` · ${weather.conditions.join("/")}`
          : ""}
      </p>
      {activityInFuture && (
        <p className="mt-0.5 text-[13px] font-semibold">
          活动日期未到：结束时间还没发生，这里的天气是预报、不是实测。
        </p>
      )}
      {weather.status === "not_added" ? (
        <p className="mt-0.5 text-[13px]">
          {weather.reason ?? "原因未知"}。不编造天气，也不因此阻断上传队列。
        </p>
      ) : (
        <>
          <p className="mt-0.5 text-[13px]">
            {weather.startTimeUtc
              ? `${fmtTime(weather.startTimeUtc)} 至 ${fmtTime(weather.endTimeUtc)}`
              : ""}
            {weather.source ? ` · 数据来源 ${weather.source}` : " · 文件原有 weather_conditions"}
            {weather.sampledCount !== null &&
            weather.sampledCount !== weather.count
              ? ` · 采样 ${weather.sampledCount} 点，写 ${weather.count} 条（其余点接口无数据）`
              : ""}
          </p>
          {weather.entries.length > 0 && (
            <details className="mt-1">
              <summary
                className="cursor-pointer text-xs font-semibold"
                aria-label="展开逐条天气数据"
              >
                逐条天气（{weather.entries.length} 条）
              </summary>
              <ul className="mt-1 space-y-0.5 font-mono text-[12px] text-[var(--dim)]">
                {weather.entries.map((e, i) => (
                  <li key={i}>
                    {fmtTime(e.timeUtc)} · {e.temperatureC ?? "—"}°C
                    {e.feelsLikeC !== null ? ` 体感${e.feelsLikeC}°C` : ""}
                    {e.conditionLabel ? ` ${e.conditionLabel}` : ""}
                    {e.windSpeedKmh !== null
                      ? ` 风${e.windSpeedKmh}km/h${e.windDirectionDeg !== null ? `/${e.windDirectionDeg}°` : ""}`
                      : ""}
                    {e.humidityPct !== null ? ` 湿度${e.humidityPct}%` : ""}
                    {e.precipProbPct !== null
                      ? ` 降水概率${e.precipProbPct}%`
                      : ""}
                    {e.precipitationMm !== null
                      ? ` 降水量${e.precipitationMm}mm`
                      : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dd className="truncate text-[26px] font-bold leading-tight tracking-tight tabular-nums">
        {value}
      </dd>
      <dt className="mt-0.5 text-xs text-[var(--dim)]">{label}</dt>
    </div>
  );
}

function SdkPanel({ sdk }: { sdk: SdkCheck }) {
  const kind =
    sdk.status === "pass"
      ? { bg: "var(--ok-bg)", fg: "var(--ok)", label: "通过" }
      : sdk.status === "fail"
        ? { bg: "var(--bad-bg)", fg: "var(--bad)", label: "不通过" }
        : sdk.status === "warn"
          ? { bg: "var(--warn-bg)", fg: "var(--warn)", label: "警告" }
          : { bg: "var(--warn-bg)", fg: "var(--warn)", label: "未完成" };
  return (
    <section
      aria-label="官方 SDK 校验结果"
      className="mt-3 rounded-lg px-3 py-3"
      style={{ background: kind.bg, border: `1px solid ${kind.fg}` }}
    >
      <p className="text-sm font-bold" style={{ color: kind.fg }}>
        官方 SDK 校验：{kind.label}
        <span className="ml-2 font-mono text-xs font-medium">
          @garmin/fitsdk {sdk.sdkVersion}
          {sdk.profileVersion ? ` · 文件 profile ${sdk.profileVersion}` : ""}
        </span>
      </p>
      {sdk.status === "unavailable" ? (
        <p className="mt-1 text-sm">
          {sdk.decodeErrors[0] ?? "SDK 校验未完成"}
          。这不算通过；原有判定和队列状态不变，文件未受影响。
        </p>
      ) : (
        <p className="mt-1 font-mono text-[13px]">
          isFIT={String(sdk.isFit)} · checkIntegrity={String(sdk.integrityOk)} ·
          解码错误 {sdk.decodeErrorCount} 个 · 交叉核对 {sdk.comparisons.length}{" "}
          项
          {sdk.mismatches.length > 0
            ? ` · 不一致 ${sdk.mismatches.length} 项`
            : " · 全部一致"}
        </p>
      )}
      {sdk.mismatches.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm font-semibold">
          {sdk.mismatches.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
      {sdk.comparisons.length > 0 && (
        <details className="mt-1.5">
          <summary
            className="cursor-pointer text-xs font-semibold"
            aria-label="展开官方 SDK 交叉核对证据"
          >
            交叉核对证据（{sdk.comparisons.length} 项）
          </summary>
          <ul className="mt-1 space-y-0.5 font-mono text-[12px] text-[var(--dim)]">
            {sdk.comparisons.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </details>
      )}
      {sdk.decodeErrors.length > 0 && sdk.status !== "unavailable" && (
        <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[13px]">
          {sdk.decodeErrors.map((e, i) => (
            <li key={i}>SDK 解码错误：{e}</li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-xs text-[var(--dim)]">
        校验对象是当前修正版文件，SDK 只解码核对、不重编码（避免丢未知/开发者字段）。
        {sdk.readOnlyBackfill
          ? "本次为打开详情时的只读补校验，未改变这条记录的队列状态，也不会触发上传。"
          : ""}
      </p>
    </section>
  );
}

type CheckItem = DetailRecord["report"]["checks"][number];
type PlanItem = DetailRecord["report"]["repairPlan"][number];

// One compact report row (user rule 2026-12-13): status badge, name and
// a one-sentence summary with the key numbers / km position, clamped
// to two lines. The full evidence is one tap away inside the row —
// folded, never deleted. Severity is always worded in the badge
// (不通过/警告/待确认/可自动修复/无法自动修复/通过), never colour alone:
// fail red, warn orange, pass green, 待确认 blue.
function ReportRow({
  badge,
  kind,
  extraBadge,
  title,
  summary,
  children,
}: {
  badge: string;
  kind: BadgeKind;
  extraBadge?: string;
  title: string;
  summary: string;
  children: ReactNode;
}) {
  return (
    <details
      className="rounded-2xl px-3.5 py-2"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <summary
        aria-label={`展开${title}详情`}
        className="cursor-pointer list-none py-1.5 [&::-webkit-details-marker]:hidden"
      >
        <span className="flex items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-bold"
            style={BADGE_STYLES[kind]}
          >
            {badge}
          </span>
          {extraBadge && (
            <span
              className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-bold"
              style={BADGE_STYLES.dim}
            >
              {extraBadge}
            </span>
          )}
          <span className="min-w-0 flex-1 text-sm font-bold leading-snug">{title}</span>
          <span aria-hidden className="shrink-0 text-xs font-semibold text-[var(--dim)]">
            展开 ›
          </span>
        </span>
        <span className="mt-1 line-clamp-2 text-[13px] leading-snug text-[var(--dim)]">
          {summary}
        </span>
      </summary>
      <div
        className="border-t py-2.5 text-sm leading-relaxed"
        style={{ borderColor: "var(--border)" }}
      >
        {children}
      </div>
    </details>
  );
}

function CheckRow({
  check,
  unfixable = false,
}: {
  check: CheckItem;
  unfixable?: boolean;
}) {
  const notice = check.status === "pass" && (check.notices?.length ?? 0) > 0;
  return (
    <ReportRow
      badge={
        check.status === "fail"
          ? "✕ 不通过"
          : check.status === "warn"
            ? "⚠ 警告"
            : notice
              ? "○ 提示"
              : "✓ 通过"
      }
      kind={
        check.status === "fail"
          ? "bad"
          : check.status === "warn"
            ? "warn"
            : notice
              ? "info"
              : "ok"
      }
      extraBadge={unfixable ? "无法自动修复" : undefined}
      title={check.title}
      summary={checkSummaryText(check)}
    >
      <p className="text-xs font-semibold text-[var(--dim)]">{checkCategory(check.id)}</p>
      <p className="mt-1">{check.evidence}</p>
      {unfixable && (
        <p className="mt-1.5 font-semibold">无法自动修复：{unfixableCheckReason(check)}</p>
      )}
      {(check.notices?.length ?? 0) > 0 && (
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          {(check.notices ?? []).map((noticeText, i) => (
            <li key={i}>{noticeText}</li>
          ))}
        </ul>
      )}
      {check.problems.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          {check.problems.map((problem, i) => (
            <li key={i}>{problem}</li>
          ))}
        </ul>
      )}
      {check.details.length > 0 && (
        <details className="mt-2">
          <summary
            aria-label={`展开${check.title}技术证据`}
            className="cursor-pointer text-xs font-bold text-[var(--dim)]"
          >
            技术证据（{check.details.length} 条）
          </summary>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] text-[var(--dim)]">
            {check.details.map((detail, i) => (
              <li key={i}>{detail}</li>
            ))}
          </ul>
        </details>
      )}
    </ReportRow>
  );
}

function PlanRow({ item }: { item: PlanItem }) {
  const badge = !item.fixable
    ? "无法自动修复"
    : item.confidence === "high"
      ? "可自动修复"
      : "待确认";
  const kind: BadgeKind = !item.fixable
    ? "dim"
    : item.confidence === "high"
      ? "warn"
      : "info";
  return (
    <ReportRow
      badge={badge}
      kind={kind}
      title={item.title}
      summary={planSummaryText(item)}
    >
      <p className="font-semibold">
        {!item.fixable
          ? "无法自动修复，原因如下；只标注，不改写数据。"
          : item.confidence === "high"
            ? "高置信可修，修复计划里默认勾选；确认后才应用，可撤销。"
            : "中置信，默认不勾选，等你确认后才修；确认后才应用，可撤销。"}
      </p>
      <p className="mt-1 text-[var(--dim)]">{item.description}</p>
      {item.meterSegments.length > 0 && (
        <details className="mt-2">
          <summary
            aria-label={`展开${item.title}全部位置`}
            className="cursor-pointer text-xs font-bold text-[var(--dim)]"
          >
            全部位置（{item.meterSegments.length} 段）
          </summary>
          <ul className="mt-1 space-y-0.5 font-mono text-[12px]">
            {item.meterSegments.map((segment, i) => (
              <li key={i}>· {segment}</li>
            ))}
          </ul>
        </details>
      )}
    </ReportRow>
  );
}

function scrollToElement(el: HTMLElement | null) {
  el?.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
    block: "start",
  });
}

// Conclusion card at the very top of the detail page: big verdict
// badge, one sentence saying whether anything needs repairing, and
// the three counts. Auto-repaired and 无法自动修复 totals sit on one
// quiet line underneath so they are visible without becoming a wall
// of text.
function ReportConclusion({
  record,
  summary,
  recheckPreservedSchedule,
}: {
  record: DetailRecord;
  summary: ReportSummary;
  recheckPreservedSchedule: boolean;
}) {
  const verdict = {
    pass: { label: "✓ 通过", kind: "ok" as BadgeKind },
    warn: { label: "⚠ 警告", kind: "warn" as BadgeKind },
    fail: { label: "✕ 不通过", kind: "bad" as BadgeKind },
  }[summary.verdict];
  const style = BADGE_STYLES[verdict.kind];
  const handedScheduled =
    record.status === "scheduled" &&
    record.handedOverAt !== null &&
    record.scheduledUploadAt !== null;
  const extra = [
    summary.autoAppliedCount > 0 ? `已自动修复 ${summary.autoAppliedCount} 项` : "",
    summary.appliedCount > summary.autoAppliedCount
      ? `已手动修复 ${summary.appliedCount - summary.autoAppliedCount} 项`
      : "",
    summary.unfixableCount > 0
      ? `无法自动修复 ${summary.unfixableCount} 项（每项展开有原因）`
      : "",
  ].filter(Boolean);
  const counts = [
    {
      label: "待修复",
      value: summary.fixable.length,
      kind: (summary.fixable.length > 0 ? "warn" : "ok") as BadgeKind,
      note:
        summary.fixable.length > 0
          ? `高置信 ${summary.highFixable.length} · 待勾选 ${summary.confirmFixable.length}`
          : "没有可修项",
    },
    {
      label: "警告/不通过",
      value: summary.flaggedChecks.length,
      kind: (summary.failChecks.length > 0
        ? "bad"
        : summary.warnChecks.length > 0
          ? "warn"
          : "ok") as BadgeKind,
      note: `警告 ${summary.warnChecks.length} · 不通过 ${summary.failChecks.length}`,
    },
    {
      label: "已通过",
      value: summary.passedChecks.length,
      kind: "ok" as BadgeKind,
      note: `共 ${summary.checks.length} 项检查`,
    },
  ];
  return (
    <section
      aria-label="检查结论"
      className="mt-3 rounded-[24px] px-4 py-4"
      style={{ background: style.background, border: `1.5px solid ${style.color}` }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="inline-flex shrink-0 items-center rounded-full px-3.5 py-1.5 text-lg font-bold"
          style={{ background: "var(--surface)", color: style.color }}
        >
          {verdict.label}
        </span>
        <p className="min-w-0 flex-1 text-lg font-bold leading-snug">
          {summary.conclusion}
        </p>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2">
        {counts.map((count) => (
          <div
            key={count.label}
            className="min-w-0 rounded-2xl px-3 py-2.5"
            style={{ background: "var(--surface)" }}
          >
            <dd
              className="text-[26px] font-bold leading-none tabular-nums"
              style={{ color: BADGE_STYLES[count.kind].color }}
            >
              {count.value}
            </dd>
            <dt className="mt-1 text-xs font-bold">{count.label}</dt>
            <p className="mt-0.5 text-[11px] leading-snug text-[var(--dim)]">{count.note}</p>
          </div>
        ))}
      </dl>
      {extra.length > 0 && (
        <p className="mt-2.5 text-[13px] font-semibold">{extra.join(" · ")}</p>
      )}
      {handedScheduled && (summary.verdict !== "pass" || recheckPreservedSchedule) && (
        <div
          role="alert"
          className="mt-3 rounded-2xl px-3 py-2.5 text-sm"
          style={{ background: "var(--surface)", border: `1px solid ${style.color}` }}
        >
          <p><strong>当前检查：</strong>{summary.verdict === "pass" ? "通过" : summary.verdict === "warn" ? "警告" : "不通过"}{recheckPreservedSchedule ? "（本次复检）" : ""}</p>
          <p className="mt-0.5"><strong>原交付状态：</strong>已交付 · 已定时，北京时间 {record.scheduleTriggerBeijing ?? ""} 触发，尚未派发。</p>
          <p className="mt-0.5">
            {recheckPreservedSchedule ? "本次复检未改变原定时" : "当前检查结论未改变原定时"}；到点仍会复验 GPS 与佳明 SDK 硬门，硬校验不过不会派发。
          </p>
        </div>
      )}
    </section>
  );
}

// Repair / confirm buttons inside the 需要处理 area, next to the
// problems. Repair opens the original repair plan (same ticking,
// repair, undo); confirm runs the same startUpload handover as the
// 处理与修复 section below, under the same conditions.
function ReportActions({
  record,
  summary,
  onOpenRepairPlan,
  onHandover,
  handoverPending,
  handoverMessage,
  handoverError,
}: {
  record: DetailRecord;
  summary: ReportSummary;
  onOpenRepairPlan?: () => void;
  onHandover?: () => void;
  handoverPending: boolean;
  handoverMessage: string;
  handoverError: string;
}) {
  const canRepair =
    record.status !== "uploaded" &&
    record.status !== "uploading" &&
    record.status !== "cancelled";
  const handedScheduled =
    record.status === "scheduled" &&
    record.handedOverAt !== null &&
    record.scheduledUploadAt !== null;
  const stage = deliveryStage(record);
  const hardFailure = summary.hardGateFailure;
  const repairLabel =
    canRepair && onOpenRepairPlan
      ? summary.fixable.length > 0
        ? `修复问题（${summary.fixable.length} 项）`
        : summary.verdict !== "pass"
          ? "查看为什么不修"
          : null
      : null;
  const canHandover =
    onHandover !== undefined &&
    record.status !== "uploaded" &&
    record.status !== "cancelled" &&
    record.status !== "uploading" &&
    record.hasCorrected &&
    !handedScheduled;
  const handoverLabel =
    record.status === "upload_failed"
      ? "交给小小v（重试）"
      : summary.verdict !== "pass"
        ? "确认没问题，交给小小v"
        : "交给小小v";
  const repairPrimary = summary.fixable.length > 0;
  const primaryStyle = { background: "var(--accent)", color: "var(--on-accent)" };
  const secondaryStyle = {
    background: "var(--surface)",
    color: "var(--text)",
    border: "1px solid var(--border)",
  };
  const buttonClass =
    "flex min-h-12 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold disabled:opacity-50";

  return (
    <div className="mt-3">
      {hardFailure && record.status !== "cancelled" && record.status !== "uploaded" && (
        <p role="alert" className="mb-2 rounded-lg px-3 py-2.5 text-sm font-semibold" style={{ background: "var(--bad-bg)", color: "var(--bad)", border: "1px solid var(--bad)" }}>
          暂不能交付：{hardFailure.reason}。所有交付入口已禁用，服务端也会硬校验。
        </p>
      )}
      {summary.sdkUnavailable && !hardFailure && record.status !== "cancelled" && record.status !== "uploaded" && (
        <p role="alert" className="mb-2 rounded-lg px-3 py-2.5 text-sm" style={BADGE_STYLES.warn}>
          佳明 SDK 第二意见未完成，不能当通过，也不能批量或全自动交付；仍可逐条人工确认。
        </p>
      )}
      {stage === "waiting_redispatch" && (
        <p role="alert" className="mb-2 rounded-lg px-3 py-2.5 text-sm font-semibold" style={BADGE_STYLES.warn}>
          等待重新派发：已经交付，但导入任务当前没有派发，也还没有导入 iGPSport。
          {record.uploadError ? ` ${record.uploadError}` : ""}
        </p>
      )}
      {(repairLabel || canHandover) && (
        <div className="flex flex-col gap-2 sm:flex-row">
          {repairLabel && (
            <button
              type="button"
              aria-label={`${repairLabel}，打开修复计划（报告区）`}
              className={buttonClass}
              style={repairPrimary ? primaryStyle : secondaryStyle}
              onClick={onOpenRepairPlan}
            >
              {repairLabel}
            </button>
          )}
          {canHandover && (
            <button
              type="button"
              aria-label={hardFailure ? `暂不能交付（报告区）：${hardFailure.reason}` : `${handoverLabel}（报告区）`}
              className={buttonClass}
              style={repairPrimary ? secondaryStyle : primaryStyle}
              disabled={handoverPending || hardFailure !== null}
              onClick={onHandover}
            >
              {handoverPending ? "正在交给小小v…" : hardFailure ? "暂不能交付" : handoverLabel}
            </button>
          )}
        </div>
      )}
      {handedScheduled && (
        <p className="text-sm font-bold">
          已交付 · 已定时，尚未派发
          {record.scheduleTriggerBeijing
            ? `：北京时间 ${record.scheduleTriggerBeijing} 到点派发`
            : ""}
          ；倒计时见下方状态区。
        </p>
      )}
      {record.status === "uploaded" && summary.problemRowCount > 0 && (
        <p className="text-sm font-semibold text-[var(--dim)]">
          已导入 iGPSport，本地文件不能再改；下面是导入时留下的报告。
        </p>
      )}
      {record.status === "uploading" && (
        <p className="text-sm font-semibold text-[var(--dim)]">
          已派发 · 导入中，尚未确认已导入；结果回写前不能修复。
        </p>
      )}
      {record.status === "cancelled" && (
        <p className="text-sm font-semibold text-[var(--dim)]">
          已取消，恢复后才能修复；报告仍保留着。
        </p>
      )}
      {handoverMessage && (
        <p
          role="status"
          className="mt-2 rounded-lg px-3 py-2.5 text-sm"
          style={stage === "waiting_redispatch" ? BADGE_STYLES.warn : BADGE_STYLES.ok}
        >
          {handoverMessage}
        </p>
      )}
      {handoverError && (
        <p
          role="alert"
          className="mt-2 rounded-lg px-3 py-2.5 text-sm"
          style={BADGE_STYLES.bad}
        >
          {handoverError}
        </p>
      )}
    </div>
  );
}

// Entry directly above the track curve (user rule 2026-12-12, kept):
// after scrolling down to the map, one tap still opens the repair
// plan or jumps back to the conclusion at the top. Counts come from
// the same summary as the conclusion, so they always match.
function IssueShortcut({
  record,
  onOpenRepairPlan,
  onViewIssues,
}: {
  record: DetailRecord;
  onOpenRepairPlan?: () => void;
  onViewIssues: () => void;
}) {
  const summary = summarizeReport(record);
  const canRepair =
    record.status !== "uploaded" &&
    record.status !== "uploading" &&
    record.status !== "cancelled";

  if (summary.problemRowCount === 0 && summary.verdict === "pass") {
    return (
      <p className="mt-3 text-sm font-semibold" style={{ color: "var(--ok)" }}>
        ✓ {summary.appliedCount > 0 ? `已修复 ${summary.appliedCount} 项 · ` : ""}
        检查通过，无需修改
      </p>
    );
  }

  const opensRepair = summary.fixable.length > 0 && canRepair;
  const label = opensRepair
    ? `需要修复 ${summary.fixable.length} 项`
    : `回到检查结论（${summary.problemRowCount} 项）`;
  const sub = [
    summary.conclusion,
    summary.unfixableCount > 0 ? `无法自动修复 ${summary.unfixableCount} 项` : "",
    `已通过 ${summary.passedChecks.length} 项`,
  ]
    .filter(Boolean)
    .join(" · ");
  const kind = BADGE_STYLES[
    summary.failChecks.length > 0
      ? "bad"
      : summary.warnChecks.length > 0
        ? "warn"
        : "ok"
  ];

  return (
    <button
      type="button"
      aria-label={`${label}，${opensRepair ? "打开修复计划" : "查看检查结论"}`}
      className="mt-3 flex min-h-14 w-full items-center gap-3 rounded-[var(--radius)] px-4 py-3 text-left"
      style={{ background: kind.background, border: `1.5px solid ${kind.color}` }}
      onClick={() =>
        opensRepair && onOpenRepairPlan ? onOpenRepairPlan() : onViewIssues()
      }
    >
      <span className="min-w-0 flex-1">
        <span className="block text-base font-bold leading-snug">{label}</span>
        <span className="mt-0.5 block text-xs font-semibold leading-relaxed text-[var(--dim)]">
          {sub}
        </span>
      </span>
      <span aria-hidden className="shrink-0 text-base font-bold" style={{ color: kind.color }}>
        {opensRepair ? "↓" : "↑"}
      </span>
    </button>
  );
}

function ChecksSummaryImpl({
  record,
  issuesRef,
  onOpenRepairPlan,
  onHandover,
  handoverPending = false,
  handoverMessage = "",
  handoverError = "",
  recheckPreservedSchedule = false,
}: {
  record: DetailRecord;
  issuesRef?: RefObject<HTMLElement | null>;
  onOpenRepairPlan?: () => void;
  onHandover?: () => void;
  handoverPending?: boolean;
  handoverMessage?: string;
  handoverError?: string;
  recheckPreservedSchedule?: boolean;
}) {
  const summary = summarizeReport(record);
  const [filter, setFilter] = useState<ReportFilter>("problems");
  const autoApplied = summary.autoAppliedItems;
  const uncoveredIds = new Set(summary.uncoveredChecks.map((c) => c.id));
  const filters: { key: ReportFilter; label: string }[] = [
    { key: "problems", label: "只看问题" },
    { key: "fixable", label: "只看待修复" },
    { key: "all", label: "全部" },
  ];
  const shownCount = filterRowCount(summary, filter);
  const groups = issueGroups(summary.flaggedChecks, record.report.repairPlan);
  const missing = missingCoverage(summary.checks);

  return (
    <>
      <ReportConclusion record={record} summary={summary} recheckPreservedSchedule={recheckPreservedSchedule} />

      {missing.length > 0 && <details className="mt-2 text-xs text-[var(--dim)]">
        <summary className="flex items-center">报告覆盖范围 · {missing.length} 项未记录 ›</summary>
        本报告未记录{missing.join("、")}。可能与规则版本或数据适用性有关，不计为异常。查看时不会更新存量报告。
      </details>}
      <section ref={issuesRef} aria-label="检查报告" className="mt-5 scroll-mt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-bold">
            {filter === "fixable"
              ? `待修复 · ${summary.fixable.length}`
              : `需要处理 · ${summary.problemRowCount}`}
          </h2>
          <p role="status" className="text-xs font-semibold text-[var(--dim)]">
            {filter === "problems" ? groups.length + " 组 · " : ""}{shownCount} 项
          </p>
        </div>

        <div
          role="group"
          aria-label="检查报告筛选"
          className="mt-2.5 flex gap-1 rounded-full p-1"
          style={{ background: "var(--surface-alt)" }}
        >
          {filters.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-label={`${option.label}（${filterRowCount(summary, option.key)} 项）`}
              aria-pressed={filter === option.key}
              className="min-h-11 flex-1 rounded-full px-2 text-sm font-bold"
              style={
                filter === option.key
                  ? { background: "var(--surface)", color: "var(--text)", boxShadow: "var(--shadow-border)" }
                  : { color: "var(--dim)" }
              }
              onClick={() => setFilter(option.key)}
            >
              {option.label}
              <span className="ml-1 text-xs tabular-nums text-[var(--dim)]">
                {filterRowCount(summary, option.key)}
              </span>
            </button>
          ))}
        </div>

        <ReportActions
          record={record}
          summary={summary}
          onOpenRepairPlan={onOpenRepairPlan}
          onHandover={onHandover}
          handoverPending={handoverPending}
          handoverMessage={handoverMessage}
          handoverError={handoverError}
        />

        <div className="mt-3 space-y-2">
          {filter === "fixable" ? (
            summary.fixable.length > 0 ? (
              <>
                {summary.highFixable.map((item) => (
                  <PlanRow key={item.id} item={item} />
                ))}
                {summary.confirmFixable.map((item) => (
                  <PlanRow key={item.id} item={item} />
                ))}
              </>
            ) : (
              <p className="rounded-2xl px-4 py-3.5 text-sm font-semibold" style={BADGE_STYLES.ok}>
                ✓ 没有待修复项。
                {summary.unfixableCount > 0
                  ? `另有无法自动修复 ${summary.unfixableCount} 项，在「只看问题」里看原因。`
                  : ""}
              </p>
            )
          ) : filter === "problems" && groups.length > 0 ? (
            groups.map(({check, plans}, index) => (
              <div key={check?.id ?? "plan-"+index} className={check && plans.length ? "space-y-1 rounded-2xl border-l-2 border-[var(--accent)] pl-2" : ""}>
                {check && <CheckRow check={check} unfixable={uncoveredIds.has(check.id)} />}
                {check && plans.length > 0 ? (
                  <details>
                    <summary className="flex items-center px-3 text-sm font-semibold text-[var(--accent)]">相关处理与标注 · {plans.length} 项 ›</summary>
                    {plans.map(item => <PlanRow key={item.id} item={item} />)}
                  </details>
                ) : plans.map(item => <PlanRow key={item.id} item={item} />)}
              </div>
            ))
          ) : summary.problemRowCount > 0 ? (
            <>
              {summary.failChecks.map((check) => (
                <CheckRow
                  key={check.id}
                  check={check}
                  unfixable={uncoveredIds.has(check.id)}
                />
              ))}
              {summary.highFixable.map((item) => (
                <PlanRow key={item.id} item={item} />
              ))}
              {summary.confirmFixable.map((item) => (
                <PlanRow key={item.id} item={item} />
              ))}
              {summary.warnChecks.map((check) => (
                <CheckRow
                  key={check.id}
                  check={check}
                  unfixable={uncoveredIds.has(check.id)}
                />
              ))}
              {summary.annotate.map((item) => (
                <PlanRow key={item.id} item={item} />
              ))}
            </>
          ) : (
            <p className="rounded-2xl px-4 py-3.5 text-sm font-semibold" style={BADGE_STYLES.ok}>
              ✓ 没有需要处理的问题，通过项在「全部」里。
            </p>
          )}
        </div>

        {filter !== "fixable" && autoApplied.length > 0 && (
          <details
            className="mt-3 rounded-2xl px-4 py-2"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <summary
              aria-label={`展开已自动修复 ${autoApplied.length} 项`}
              className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold"
            >
              <span style={{ color: "var(--ok)" }}>✓ 已自动修复 · {autoApplied.length}</span>
              <span aria-hidden className="text-xs text-[var(--dim)]">展开 ›</span>
            </summary>
            <div className="space-y-2 pb-2">
              {autoApplied.map(({ entry, item }, i) => (
                <ReportRow
                  key={`${item.id}-${i}`}
                  badge={isAutoMisuseEntry(entry) ? "⚠ 自动修复误用" : "✓ 已自动修复"}
                  kind={isAutoMisuseEntry(entry) ? "warn" : "ok"}
                  title={item.title}
                  summary={`${item.count} 处 · ${item.description}`}
                >
                  {isAutoMisuseEntry(entry) && (
                    <p className="font-bold" style={{ color: "var(--warn)" }}>
                      升级前自动修复误用，不是你勾选的；可在处理区撤销。
                    </p>
                  )}
                  <p className="text-[var(--dim)]">{item.description}</p>
                  <p className="mt-1 text-xs text-[var(--dim)]">
                    {new Date(entry.at).toLocaleString("zh-CN", { hour12: false })} ·{" "}
                    {entry.summary}
                  </p>
                  <p className="mt-1 text-xs text-[var(--dim)]">
                    修复前后逐段数字对比在下方处理区的修复记录里。
                  </p>
                </ReportRow>
              ))}
            </div>
          </details>
        )}

        {filter === "all" && summary.passedChecks.length > 0 && (
          <details
            className="mt-3 rounded-2xl px-4 py-2"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <summary
              aria-label={`展开已通过 ${summary.passedChecks.length} 项`}
              className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold"
            >
              <span style={{ color: "var(--ok)" }}>
                ✓ 已通过 {summary.passedChecks.length} 项
              </span>
              <span aria-hidden className="text-xs text-[var(--dim)]">展开 ›</span>
            </summary>
            <div className="space-y-2 pb-2">
              {summary.passedChecks.map((check) => (
                <CheckRow key={check.id} check={check} />
              ))}
            </div>
          </details>
        )}

        <div className="mt-3 space-y-2">
          {record.report.gpsCheck && (
            <details open={record.report.gpsCheck.status === "fail"} className="rounded-[var(--radius)] px-4 py-2" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              <summary aria-label="查看 GPS 硬校验证据" className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold"><span>GPS 硬校验证据</span><span aria-hidden className="text-[var(--dim)]">›</span></summary>
              <GpsPanel gps={record.report.gpsCheck} />
            </details>
          )}
          {record.report.sdkCheck && (
            <details open={record.report.sdkCheck.status === "fail"} className="rounded-[var(--radius)] px-4 py-2" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              <summary aria-label="查看佳明 SDK 证据" className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold"><span>佳明 SDK 证据</span><span aria-hidden className="text-[var(--dim)]">›</span></summary>
              <SdkPanel sdk={record.report.sdkCheck} />
            </details>
          )}
          {record.report.weather && (
            <details className="rounded-[var(--radius)] px-4 py-2" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              <summary aria-label="查看天气证据" className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold"><span>天气证据</span><span aria-hidden className="text-[var(--dim)]">›</span></summary>
              <WeatherPanel
                weather={record.report.weather}
                activityInFuture={isFutureActivityEnd(record.report.summary.endTimeUtc)}
              />
            </details>
          )}
        </div>
      </section>
    </>
  );
}

const ChecksSummary = memo(ChecksSummaryImpl);

function TrackMapImpl({
  track,
  cursorIdx,
  onPick,
}: {
  track: Track;
  cursorIdx: number | null;
  onPick: (idx: number) => void;
}) {
  // Interactive map only (user decision 2026-12-11: the static basemap
  // was removed — its grade-run paths were closed into polygons by the
  // static service, drawing straight chords across the track). The map
  // shows as soon as the detail opens; while the control loads there is
  // an explicit loading state, and if it cannot run (some surfaces
  // block its worker, leaving a blank box) a retryable error replaces
  // it instead of a blank frame.
  const [mapState, setMapState] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const [attempt, setAttempt] = useState(0);
  const mapWrapRef = useRef<HTMLDivElement>(null);

  // Watchdog: poll for the map canvas; none within 9s means the control
  // cannot run here. onUnavailable covers the cases it does report.
  useEffect(() => {
    if (mapState !== "loading") return;
    const started = Date.now();
    const t = setInterval(() => {
      if (mapWrapRef.current?.querySelector("canvas")) {
        setMapState("ready");
        clearInterval(t);
      } else if (Date.now() - started > 9000) {
        setMapState("failed");
        clearInterval(t);
      }
    }, 250);
    return () => clearInterval(t);
  }, [mapState, attempt]);

  // The interactive control remounts when places change, so its cursor
  // pin follows the chart scrub with a short debounce.
  const [mapCursorIdx, setMapCursorIdx] = useState<number | null>(cursorIdx);
  useEffect(() => {
    const t = setTimeout(() => setMapCursorIdx(cursorIdx), 0);
    return () => clearTimeout(t);
  }, [cursorIdx]);

  const gpsPoints = useMemo(
    () =>
      track.points
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => p.lat !== null && p.lon !== null),
    [track.points],
  );

  const overlays = useMemo(() => {
    const features: {
      type: "Feature";
      properties: { cat: string };
      geometry: { type: "LineString"; coordinates: [number, number][] };
    }[] = [];
    let run: [number, number][] = [];
    let runCat: string | null = null;
    const flush = () => {
      if (runCat !== null && run.length >= 2) {
        features.push({
          type: "Feature",
          properties: { cat: runCat },
          geometry: { type: "LineString", coordinates: run },
        });
      }
      run = [];
      runCat = null;
    };
    for (let k = 0; k < gpsPoints.length - 1; k++) {
      const a = gpsPoints[k];
      const b = gpsPoints[k + 1];
      if (!a || !b) continue;
      if (!connected(a.p.gpsSegmentId, b.p.gpsSegmentId)) {
        flush();
        continue;
      }
      const grades = [a.p.grade, b.p.grade].filter(
        (g): g is number => g !== null,
      );
      const cat = gradeCat(
        grades.length === 2
          ? grades.reduce((x, y) => x + y, 0) / grades.length
          : null,
      );
      const aCoord: [number, number] = [a.p.lon ?? 0, a.p.lat ?? 0];
      const bCoord: [number, number] = [b.p.lon ?? 0, b.p.lat ?? 0];
      if (cat !== runCat) {
        flush();
        runCat = cat;
        run = [aCoord, bCoord];
      } else {
        run.push(bCoord);
      }
    }
    flush();
    const colorExpr: unknown[] = ["match", ["get", "cat"]];
    for (const c of GRADE_CATS) colorExpr.push(c.key, c.color);
    colorExpr.push("#8a8f98");
    return [
      {
        id: "track",
        data: { type: "FeatureCollection", features },
        layers: [
          {
            id: "track-casing",
            type: "line",
            source: "track",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#ffffff",
              "line-width": 7,
              "line-opacity": 0.85,
            },
          },
          {
            id: "track-line",
            type: "line",
            source: "track",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": colorExpr, "line-width": 4.5 },
          },
        ],
      },
    ];
  }, [gpsPoints, track.totalPoints]);

  const { places, placeToPointIdx, cursorPlaceIdx } = useMemo(() => {
    const first = gpsPoints[0];
    const last = gpsPoints[gpsPoints.length - 1];
    const list: { label: string; lat: number; lng: number }[] = [];
    const mapping: number[] = [];
    if (first) {
      list.push({ label: "起点", lat: first.p.lat ?? 0, lng: first.p.lon ?? 0 });
      mapping.push(first.idx);
    }
    const waypointCount = Math.min(36, Math.max(0, gpsPoints.length - 2));
    for (let w = 1; w <= waypointCount; w++) {
      const entry = gpsPoints[Math.floor((w * gpsPoints.length) / (waypointCount + 1))];
      if (!entry) continue;
      list.push({ label: "", lat: entry.p.lat ?? 0, lng: entry.p.lon ?? 0 });
      mapping.push(entry.idx);
    }
    if (last && last !== first) {
      list.push({ label: "终点", lat: last.p.lat ?? 0, lng: last.p.lon ?? 0 });
      mapping.push(last.idx);
    }
    let cursorPlace: number | null = null;
    const cursorPoint =
      mapCursorIdx !== null ? track.points[mapCursorIdx] : undefined;
    if (cursorPoint && cursorPoint.lat !== null && cursorPoint.lon !== null) {
      cursorPlace = list.length;
      list.push({
        label: "当前",
        lat: cursorPoint.lat,
        lng: cursorPoint.lon,
      });
      mapping.push(mapCursorIdx ?? 0);
    }
    return {
      places: list,
      placeToPointIdx: mapping,
      cursorPlaceIdx: cursorPlace,
    };
  }, [gpsPoints, mapCursorIdx, track.points]);

  const centerZoom = useMemo(() => {
    if (!track.bounds) return {};
    const { minLat, maxLat, minLon, maxLon } = track.bounds;
    const latSpan = Math.max(0.001, maxLat - minLat);
    const lonSpan = Math.max(0.001, maxLon - minLon);
    const span = Math.max(lonSpan, latSpan * 1.6);
    const zoom = Math.min(
      16,
      Math.max(3, Math.floor(Math.log2(360 / span))),
    );
    return {
      center: { lat: (minLat + maxLat) / 2, lng: (minLon + maxLon) / 2 },
      zoom,
    };
  }, [track.bounds]);

  const first = gpsPoints[0]?.p;
  const last = gpsPoints[gpsPoints.length - 1]?.p;

  return (
    <section aria-label="轨迹地图" className="mt-4">
      <h3 className="text-base font-bold">
        轨迹地图
        <span className="ml-2 text-xs font-normal text-[var(--dim)]">
          {track.gpsPointCount} 个 GPS 点
          {first && last
            ? ` · 起点 ${first.lat?.toFixed(5)}, ${first.lon?.toFixed(5)}`
            : ""}
        </span>
      </h3>

      {mapState === "failed" ? (
        <div
          className="mt-2 flex flex-col items-center justify-center gap-2 rounded-[var(--radius)] px-4 py-8 text-center"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border)",
          }}
        >
          <p className="text-sm font-bold">交互地图加载失败</p>
          <p className="text-sm text-[var(--dim)]">
            地图控件在当前环境没有加载出来（轨迹数据本身完整，共{" "}
            {track.gpsPointCount} 个 GPS 点）。点重试重新加载；下方曲线和定位读数不受影响。
          </p>
          <button
            type="button"
            aria-label="重试加载交互地图"
            className="mt-1 rounded-full px-4 py-2 text-sm font-semibold"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            onClick={() => {
              setAttempt((a) => a + 1);
              setMapState("loading");
            }}
          >
            重试加载地图
          </button>
        </div>
      ) : (
        <div ref={mapWrapRef} className="relative">
          <MapViewer
            key={attempt}
            places={places}
            overlays={overlays}
            center={centerZoom.center}
            zoom={centerZoom.zoom}
            selectedIndex={cursorPlaceIdx}
            onSelectPlace={(index) => {
              if (index === null) return;
              const pointIdx = placeToPointIdx[index];
              if (pointIdx !== undefined) onPick(pointIdx);
            }}
            onUnavailable={() => setMapState("failed")}
            marker={(place, index) => {
              const isCursor = index === cursorPlaceIdx;
              const isStart = place.label === "起点";
              const isEnd = place.label === "终点";
              if (isCursor) {
                return `<div style="width:18px;height:18px;border-radius:50%;background:#111;border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45)"></div>`;
              }
              if (isStart || isEnd) {
                return `<div style="min-width:22px;height:22px;padding:0 4px;border-radius:11px;background:${isStart ? "#2e7d32" : "#b3261e"};color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)">${isStart ? "起" : "终"}</div>`;
              }
              return `<div style="width:10px;height:10px;border-radius:50%;background:rgba(255,255,255,.9);border:2px solid #555"></div>`;
            }}
            className="mt-2 w-full overflow-hidden rounded-[var(--radius)]"
            style={{ height: 340, border: "1px solid var(--border)" }}
          />
          {mapState === "loading" && (
            <div
              aria-live="polite"
              className="pointer-events-none absolute inset-0 mt-2 flex items-center justify-center rounded-[var(--radius)] text-sm text-[var(--dim)]"
              style={{ background: "var(--surface)" }}
            >
              正在加载交互地图与轨迹…
            </div>
          )}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
        <span className="font-semibold text-[var(--text)]">轨迹 · {gradeLabel(track)}</span>
        {GRADE_CATS.map((c) => (
          <span key={c.key} className="inline-flex items-center gap-1">
            <span
              aria-hidden
              className="inline-block h-1.5 w-5 rounded-full"
              style={{ background: c.color }}
            />
            {c.label}
          </span>
        ))}
        <span>黑点为当前定位</span>
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">WGS-84，未做 GCJ-02 偏移；GPS 中断段不连线。</p>
      <details className="mt-1">
        <summary aria-label="查看地图坐标说明" className="cursor-pointer text-xs font-bold text-[var(--dim)]">坐标说明</summary>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">轨迹与地图均为 WGS-84 坐标，未做 GCJ-02 偏移转换：境外（如巴黎）直接与道路对齐；国内轨迹若与地图道路有系统性偏移，以轨迹形状和下方定位读数为准。GPS 中断段不连线，避免画出假轨迹。在下方曲线上滑动，地图上的黑点跟随移动。</p>
      </details>
    </section>
  );
}

const TrackMap = memo(TrackMapImpl);

function TrackChart({
  points,
  metric,
  cursorIdx,
  onCursor,
  onCommit,
}: {
  onCommit: (idx: number) => void;
  points: TrackPoint[];
  metric: MetricKey;
  cursorIdx: number | null;
  onCursor: (idx: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<uPlot | null>(null);
  const onCursorRef = useRef(onCursor);
  onCursorRef.current = onCursor;
  const lastEmittedRef = useRef<number | null>(null);
  const cursorIdxRef = useRef(cursorIdx);
  cursorIdxRef.current = cursorIdx;
  // uPlot also fires setCursor while a rebuilt chart commits size or
  // scales. Those are not user scrubs: only a pointer actually inside
  // this chart may move the shared sample through the hook.
  const pointerInsideRef = useRef(false);
  const meta = METRICS.find((m) => m.key === metric) ?? METRICS[0];

  useEffect(() => {
    const el = containerRef.current;
    if (!el || points.length === 0 || !meta) return;
    const width = Math.max(280, el.clientWidth);
    const data: uPlot.AlignedData = [
      points.map((p) => p.elapsedSec),
      points.map((p) => p[metric]),
      metric === "altitude" ? points.map(() => null) : points.map((p) => p.altitude),
      points.map((p) => (fieldChanged(p.repairedFields, metric) ? p[metric] : null)),
    ];
    const dark =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    const axisColor = dark ? "#9aa3ad" : "#5d6659";
    const gridColor = dark ? "rgba(255,255,255,.08)" : "rgba(0,0,0,.07)";
    const chart = new uPlot(
      {
        width,
        height: 230,
        legend: { show: false },
        cursor: {
          drag: { x: false, y: false },
          points: { size: 7 },
        },
        scales: {
          x: { time: false },
          y: {},
          alt: {},
        },
        axes: [
          {
            stroke: axisColor,
            grid: { stroke: gridColor },
            values: (_u, vals) => vals.map((v) => fmtDuration(v)),
          },
          {
            scale: "y",
            stroke: axisColor,
            grid: { stroke: gridColor },
            label: `${meta.label}（${meta.unit}）`,
            labelSize: 14,
          },
          {
            scale: "alt",
            side: 1,
            stroke: axisColor,
            grid: { show: false },
            label: metric === "altitude" ? "" : "海拔（m）",
            labelSize: 14,
          },
        ],
        series: [
          {},
          {
            label: meta.label,
            scale: "y",
            stroke: meta.color,
            width: 1.8,
            spanGaps: false,
            points: { show: false },
          },
          {
            label: "海拔",
            scale: "alt",
            stroke: dark ? "rgba(184,230,46,.55)" : "rgba(76,154,42,.55)",
            fill: dark ? "rgba(184,230,46,.10)" : "rgba(76,154,42,.10)",
            width: 1,
            spanGaps: false,
            points: { show: false },
          },
          {
            label: "修复点",
            scale: "y",
            stroke: "#111111",
            width: 0,
            spanGaps: false,
            points: {
              show: true,
              size: 9,
              stroke: dark ? "#ffffff" : "#111111",
              fill: "rgba(255,255,255,0)",
              width: 2,
            },
          },
        ],
        hooks: {
          setCursor: [
            (u) => {
              if (!pointerInsideRef.current) return;
              const idx = u.cursor.idx;
              if (idx !== null && idx !== undefined) {
                lastEmittedRef.current = idx;
                onCursorRef.current(idx);
              }
            },
          ],
        },
      },
      data,
      el,
    );
    chartRef.current = chart;
    // Metric switches and derived-data refreshes rebuild uPlot. A
    // fresh chart has no cursor, so forget the old chart's emitted
    // index and restore the locator to the same effective sample
    // before the user touches anything.
    lastEmittedRef.current = null;
    const restoreCursor = () => {
      const idx = cursorIdxRef.current;
      if (idx === null) return;
      const point = points[idx];
      if (!point) return;
      const position = cursorPosition(point.elapsedSec, (sec) => chart.valToPos(sec, "x"));
      if (!position) return;
      chart.setCursor(position, false);
      lastEmittedRef.current = idx;
    };
    restoreCursor();

    const resize = () => {
      const w = Math.max(280, el.clientWidth);
      if (Math.abs(w - chart.width) > 2) {
        chart.setSize({ width: w, height: 230 });
        restoreCursor();
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => {
      observer.disconnect();
      chart.destroy();
      if (chartRef.current === chart) chartRef.current = null;
    };
  }, [points, metric, meta]);

  // External cursor moves (map waypoint tap) sync into the chart; moves
  // that originated in the chart itself are skipped to avoid fighting
  // the user's finger.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || cursorIdx === null) return;
    if (lastEmittedRef.current === cursorIdx) return;
    const point = points[cursorIdx];
    if (!point) return;
    const left = chart.valToPos(point.elapsedSec, "x");
    if (!Number.isFinite(left)) return;
    chart.setCursor({ left, top: 100 }, false);
    lastEmittedRef.current = cursorIdx;
  }, [cursorIdx, points, metric]);

  const scrubFrameRef = useRef<number | null>(null);
  const pendingScrubXRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (scrubFrameRef.current !== null)
        window.cancelAnimationFrame(scrubFrameRef.current);
    },
    [],
  );
  const scrub = (clientX: number) => {
    pendingScrubXRef.current = clientX;
    if (scrubFrameRef.current !== null) return;
    scrubFrameRef.current = window.requestAnimationFrame(() => {
      scrubFrameRef.current = null;
      const x = pendingScrubXRef.current;
      const chart = chartRef.current;
      if (x === null || !chart) return;
      const over = chart.over.getBoundingClientRect();
      const idx = chart.posToIdx(x - over.left);
      if (idx >= 0 && idx < points.length) {
        lastEmittedRef.current = idx;
        onCursorRef.current(idx);
        chart.setCursor({ left: x - over.left, top: 100 }, false);
      }
    });
  };

  return (
    <section aria-label={`${meta?.label ?? ""}曲线`} className="mt-2">
      <div
        ref={containerRef}
        className="w-full overflow-hidden rounded-[var(--radius)]"
        style={{
          background: "var(--surface)",
          border: "1px solid var(--border)",
          touchAction: "pan-y",
        }}
        onPointerUp={(e) => {
          pointerInsideRef.current = false;
          if (scrubFrameRef.current !== null) window.cancelAnimationFrame(scrubFrameRef.current);
          scrubFrameRef.current = null;
          const chart = chartRef.current;
          if (!chart) return;
          const idx = chart.posToIdx(e.clientX - chart.over.getBoundingClientRect().left);
          if (idx >= 0 && idx < points.length) {
            onCursorRef.current(idx);
            onCommit(idx);
          }
        }}
        onPointerEnter={() => {
          pointerInsideRef.current = true;
        }}
        onPointerLeave={() => {
          pointerInsideRef.current = false;
        }}
        onPointerDown={(e) => {
          pointerInsideRef.current = true;
          scrub(e.clientX);
        }}
        onPointerMove={(e) => {
          pointerInsideRef.current = true;
          if (e.buttons > 0 || e.pointerType === "touch") scrub(e.clientX);
        }}
      />
      <p className="mt-1 text-xs text-[var(--dim)]">
        横轴为开始后时长；{meta?.label}曲线（{meta?.unit}）
        {metric !== "altitude" ? "，淡绿色为海拔（右轴）" : ""}
        。手指或鼠标在曲线上滑动即可定位，空心圈为本指标较上一版的变化。
      </p>
    </section>
  );
}

function SamplingNote({evidence:d}:{evidence:NonNullable<Track["duplicateSeconds"]>}) {
  const ratio = (pair:typeof d.adjacent) => pair.count
    ? `${pair.different}/${pair.count}（${(100*pair.different/pair.count).toFixed(1)}%）`
    : "无可比区间";
  return <details className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
    <summary className="font-semibold">同秒多点 · 时间精度可能影响速度核对，查看对照</summary>
    <p>连续同秒组 {d.seconds} 组，多出 {d.extra} 个采样，其中 {d.moving} 组检测到坐标变化。</p>
    <p>GPS 位移速度与记录速度差超过 1 m/s 的区间占比（相隔 1–5 秒）</p>
    <p>原相邻点　{ratio(d.adjacent)}</p>
    <p>每组取首点　{ratio(d.firstPerSecond)}</p>
    <p>仅按当前文件对照，不能据此断定误报。保留全部原始记录和正式检查结论。</p>
  </details>;
}
