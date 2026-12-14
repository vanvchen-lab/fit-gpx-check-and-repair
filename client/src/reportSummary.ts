// One presentation caliber for the check report, shared by the detail
// conclusion, the report filter and the list tags so the three can
// never disagree about whether a record needs repairing.
//
// This module only classifies what the server already reported. It
// does not invent repairs: a plan item the server marked annotate-only
// stays 无法自动修复 here, and a flagged check with no repair-plan
// counterpart is labelled the same way, with the reason stated.
// Physiology/sensor traces without independent truth (heart-rate
// reconstruction, injected "natural" fluctuation, deleting timer-stop
// records, adding sensor device_info entries that were never in the
// file, cleaning provenance traces) are not deterministic repairs, so
// they are surfaced for the user to confirm instead of being rewritten
// to look clean.

import {
  activeAppliedRepairs,
  activeRepairEntries,
  isAutoMisuseEntry,
  type RepairLogEntryLike,
} from "./repairState";
import {
  currentVerdict,
  hardGateFailure,
  sdkUnavailable,
  type HardGateFailure,
} from "../../server/src/deliveryRules";

export interface CheckLike {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail";
  evidence: string;
  details: string[];
  problems: string[];
  notices?: string[];
  gate: boolean;
}

export interface PlanItemLike {
  id: string;
  title: string;
  count: number;
  fixable: boolean;
  description: string;
  meterSegments: string[];
  confidence: "high" | "medium" | "low";
  defaultSelected: boolean;
}

export interface ReportRecordLike {
  verdict: "pass" | "warn" | "fail";
  report: {
    verdict?: "pass" | "warn" | "fail";
    slopeGate?: boolean;
    checks: CheckLike[];
    repairPlan: PlanItemLike[];
    gpsCheck?: {
      status: "pass" | "fail" | "unavailable";
      evidence?: string;
    } | null;
    sdkCheck?: {
      status: "pass" | "warn" | "fail" | "unavailable";
      mismatches?: string[];
      decodeErrors?: string[];
    } | null;
  };
  repairLog: RepairLogEntryLike[];
}

export type ReportFilter = "problems" | "fixable" | "all";

// Checks whose flagged result is already represented by a named
// repair-plan item, so the unfixable count does not double-count them.
const CHECK_PLAN_IDS: Record<string, string[]> = {
  "altitude-cliff": ["altitude-cliff"],
  ascent: ["ascent-mismatch"],
  provenance: ["provenance-traces"],
  "pause-events": ["pause-events"],
  "pause-hr-recovery": ["pause-hr-recovery"],
  "start-hr-rise": ["start-hr-rise"],
  "cadence-power-switches": ["cadence-power-switches"],
  "stop-start-template": ["stop-start-template"],
  synthetic: ["synthetic-features"],
  slope: ["grade-spike", "grade-long", "grade-long-fill", "no-grade"],
  "speed-slope": [
    "power-gap",
    "power-gap-medium",
    "power-gap-long",
    "power-gap-long-fill",
    "power-coast",
    "power-coast-fill",
    "power-gap-unstable",
    "power-gap-unstable-fill",
    "no-power",
  ],
  cross: [
    "power-gap",
    "power-gap-medium",
    "power-coast",
    "hr-spike",
    "no-power",
  ],
  hr: ["hr-spike", "hr-restart", "pause-hr"],
  "cadence-power": ["cadence-zero", "no-power"],
  "start-stop": ["start-ramp", "start-full-speed", "pause-zero"],
};

// Why a flagged check with no repair-plan item cannot be auto-repaired.
// Wording is factual and specific: what is missing, not a vague
// "unsupported".
const UNFIXABLE_CHECK_REASONS: Record<string, string> = {
  "speed-second-jumps":
    "没有独立真值：平滑逐秒速度等于重新编一遍速度曲线，还会牵动距离与计时对账，所以只定位、不改写。",
  "restart-hr-rise":
    "心率是生理采样，没有独立真值：重构重启后的心率等于编造心率，所以只标注升幅、不改写。",
  "timer-stop-records":
    "停表期记录是源文件本身的形态：删掉会改动原始记录和 elapsed/timer 对账证据，所以只报告条数与冻结情况。",
  "altitude-cliff": "海拔本身不改：陡坡或海拔毛刺只能定位，不能靠改海拔抹掉。",
  ascent:
    "汇总爬升与海拔推算对不上时无法知道哪边是真值，不擅自改写 session/lap 汇总。",
  provenance: "来源痕迹不清理：删掉生成/估算痕迹不等于修好数据。",
  synthetic: "合成特征是多项提示的组合，没有单点真值可修。",
  "sensor-device-completeness":
    "文件里没有的传感器条目不补造：补 device_info 等于声称用过没记录的传感器。",
  "gps-integrity": "GPS 经纬度永不修改，逐点校验不过只能拦下、不能改轨迹。",
  sdk: "官方 SDK 硬校验不过时不重编码蒙混，只能停在待确认。",
  integrity: "文件结构或 CRC 硬校验问题没有安全的确定性修复。",
  "parse-error": "文件解析失败，没有可修复的采样数据。",
  consistency: "总量之间对不上时无法知道哪边是真值，不擅自改汇总。",
};

export function unfixableCheckReason(check: CheckLike): string {
  return (
    UNFIXABLE_CHECK_REASONS[check.id] ??
    "没有独立真值或确定性修复方法，只标注证据，由你确认。"
  );
}

const CATEGORIES: { label: string; ids: string[] }[] = [
  {
    label: "坡度与海拔",
    ids: ["slope", "altitude-cliff", "ascent", "constant-altitude", "critical-grade"],
  },
  {
    label: "速度、功率与踏频",
    ids: [
      "speed-slope",
      "speed-second-jumps",
      "cadence-power",
      "cadence-power-switches",
      "cross",
    ],
  },
  {
    label: "心率、暂停与停启",
    ids: [
      "hr",
      "start-stop",
      "pause-events",
      "pause-hr-recovery",
      "restart-hr-rise",
      "timer-stop-records",
      "start-hr-rise",
      "stop-start-template",
    ],
  },
  {
    label: "总量与来源",
    ids: ["consistency", "provenance", "sensor-device-completeness", "synthetic"],
  },
  {
    label: "文件与硬校验",
    ids: ["integrity", "parse-error", "sim", "gps-integrity", "sdk", "weather"],
  },
];

export function checkCategory(id: string): string {
  return CATEGORIES.find((c) => c.ids.includes(id))?.label ?? "其他检查";
}

export interface ReportSummary {
  /** Current report verdict, never a stale queue-column copy. */
  verdict: "pass" | "warn" | "fail";
  hardGateFailure: HardGateFailure | null;
  sdkUnavailable: boolean;
  checks: CheckLike[];
  failChecks: CheckLike[];
  warnChecks: CheckLike[];
  flaggedChecks: CheckLike[];
  passedChecks: CheckLike[];
  fixable: PlanItemLike[];
  highFixable: PlanItemLike[];
  confirmFixable: PlanItemLike[];
  annotate: PlanItemLike[];
  /** Flagged checks no repair-plan item represents. */
  uncoveredChecks: CheckLike[];
  /**
   * Flagged checks that are neither represented by a repair-plan item
   * nor classified as unfixable. This is deliberately disjoint from
   * fixable and unfixable items, so one issue is never shown as both
   * 待确认 and 无法修复.
   */
  confirmationCount: number;
  /** Annotate-only plan items + uncovered flagged checks. */
  unfixableCount: number;
  autoEntries: RepairLogEntryLike[];
  autoAppliedItems: {
    entry: RepairLogEntryLike;
    item: RepairLogEntryLike["applied"][number];
  }[];
  autoAppliedCount: number;
  appliedCount: number;
  /** Rows in 需要处理： every fail/warn check + every plan item. */
  problemRowCount: number;
  /** Problem rows + every passed check. */
  allRowCount: number;
  /** One-sentence conclusion, e.g. 需要修复 2 项 / 无需修复 / 有 3 项待你确认. */
  conclusion: string;
  conclusionKind: "ok" | "warn" | "bad" | "info";
}

export function summarizeReport(record: ReportRecordLike): ReportSummary {
  const checks = record.report.checks;
  const plan = record.report.repairPlan;
  const failChecks = checks.filter((c) => c.status === "fail");
  const warnChecks = checks.filter((c) => c.status === "warn");
  const flaggedChecks = [...failChecks, ...warnChecks];
  const passedChecks = checks.filter((c) => c.status === "pass");
  const fixable = plan.filter((i) => i.fixable);
  const highFixable = fixable.filter((i) => i.confidence === "high");
  const confirmFixable = fixable.filter((i) => i.confidence !== "high");
  const annotate = plan.filter((i) => !i.fixable);
  const planIds = new Set(plan.map((i) => i.id));
  const uncoveredChecks = flaggedChecks.filter((check) => {
    const related = CHECK_PLAN_IDS[check.id];
    if (related) return !related.some((id) => planIds.has(id));
    // An unmapped flagged check is only certainly unrepresented when
    // the plan is empty; with a plan present we do not guess.
    return plan.length === 0 || check.id in UNFIXABLE_CHECK_REASONS;
  });
  const autoEntries = activeRepairEntries(record.repairLog).filter(
    (entry) =>
      entry.source === "auto-high" ||
      entry.summary.includes("高置信自动修复已应用") ||
      isAutoMisuseEntry(entry),
  );
  const autoAppliedItems = autoEntries.flatMap((entry) =>
    entry.applied.map((item) => ({ entry, item })),
  );
  const autoAppliedCount = autoAppliedItems.length;
  const appliedCount = activeAppliedRepairs(record.repairLog).length;
  const unfixableCount = annotate.length + uncoveredChecks.length;
  const uncoveredIds = new Set(uncoveredChecks.map((check) => check.id));
  const confirmationCount = flaggedChecks.filter((check) => {
    if (uncoveredIds.has(check.id)) return false;
    const related = CHECK_PLAN_IDS[check.id];
    return !related?.some((id) => planIds.has(id));
  }).length;

  let conclusion: string;
  let conclusionKind: ReportSummary["conclusionKind"];
  if (fixable.length > 0) {
    conclusion =
      `需要修复 ${fixable.length} 项` +
      (confirmFixable.length > 0
        ? `，其中 ${confirmFixable.length} 项待你确认勾选`
        : "") +
      (confirmationCount > 0 ? `，另有 ${confirmationCount} 项待你确认` : "");
    conclusionKind = failChecks.length > 0 ? "bad" : "warn";
  } else if (confirmationCount > 0) {
    conclusion = `没有可自动修复项，有 ${confirmationCount} 项待你确认`;
    conclusionKind = failChecks.length > 0 ? "bad" : "info";
  } else if (unfixableCount > 0) {
    // The unfixable total and its reasons are rendered beside this
    // conclusion; do not relabel those same items as 待确认 here.
    conclusion = "没有可自动修复项";
    conclusionKind = failChecks.length > 0 ? "bad" : "info";
  } else {
    conclusion = "无需修复";
    conclusionKind = "ok";
  }

  return {
    verdict: currentVerdict(record),
    hardGateFailure: hardGateFailure(record),
    sdkUnavailable: sdkUnavailable(record),
    checks,
    failChecks,
    warnChecks,
    flaggedChecks,
    passedChecks,
    fixable,
    highFixable,
    confirmFixable,
    annotate,
    uncoveredChecks,
    confirmationCount,
    unfixableCount,
    autoEntries,
    autoAppliedItems,
    autoAppliedCount,
    appliedCount,
    problemRowCount: flaggedChecks.length + plan.length,
    allRowCount: checks.length + plan.length,
    conclusion,
    conclusionKind,
  };
}

export function filterRowCount(
  summary: ReportSummary,
  filter: ReportFilter,
): number {
  if (filter === "fixable") return summary.fixable.length;
  if (filter === "all") return summary.allRowCount;
  return summary.problemRowCount;
}

/** One-line summary for a check row: the server evidence already
 *  carries the key numbers and km positions; fall back to the first
 *  problem line when evidence is empty. */
export function checkSummaryText(check: CheckLike): string {
  const issue = check.problems.find(problem => problem.trim())?.trim();
  return (check.status !== "pass" && issue) || check.evidence.trim() || issue || check.title;
}

/** One-line summary for a repair-plan row: count + first located
 *  segment (km position) when the server located one. */
export function planSummaryText(item: PlanItemLike): string {
  const first = item.meterSegments[0];
  const more =
    item.meterSegments.length > 1 ? ` 等 ${item.meterSegments.length} 段` : "";
  return first
    ? `${item.count} 处 · ${first}${more}`
    : `${item.count} 处 · ${item.description}`;
}

// Ambiguous many-to-many links stay separate. This grouping never changes counts.
export function issueGroups<C extends { id: string }, P extends { id: string }>(
  checks: C[], plans: P[],
) {
  const groups: { check?: C; plans: P[] }[] = checks.map(check => ({ check, plans: [] }));
  for (const plan of plans) {
    const matches = groups.filter(g => g.check && CHECK_PLAN_IDS[g.check.id]?.includes(plan.id));
    if (matches.length === 1) matches[0]!.plans.push(plan);
    else groups.push({ plans: [plan] });
  }
  return groups;
}

export function missingCoverage(checks: { id: string }[]) {
  const recorded = new Set(checks.map(c => c.id));
  return Object.entries({
    "speed-second-jumps": "逐秒速度跳变",
    "restart-hr-rise": "重启心率",
    "timer-stop-records": "停表期记录",
    "sensor-device-completeness": "传感器记录完整性",
  }).filter(([id]) => !recorded.has(id)).map(([, label]) => label);
}
