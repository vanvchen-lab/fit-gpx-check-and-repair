// One repair-display caliber for the list, detail page, and trend
// counts. "已修复" is never a cosmetic relabel: the current file must
// still contain an applied repair (undo entries pop the repair stack)
// and every current check must pass. Remaining warnings or failures
// stay visible in the badge and in the report.

export interface AppliedRepairLike {
  id: string;
  title: string;
  count: number;
  description: string;
}

export interface RepairLogEntryLike {
  at: string;
  summary: string;
  applied: AppliedRepairLike[];
  // Written by the server for every new entry from 2026-12-12 on.
  // Legacy entries have no source, which is exactly what lets the
  // verified pre-upgrade misuse signature below stay narrow: a
  // medium repair the user ticks from now on always carries
  // source "manual" and can never be labelled a misuse.
  source?: "auto-high" | "manual" | "undo";
}

export interface RepairRecordLike {
  verdict: "pass" | "warn" | "fail";
  report: {
    verdict?: "pass" | "warn" | "fail";
    checks: { status: "pass" | "warn" | "fail" }[];
  };
  repairLog: RepairLogEntryLike[];
}

const MEDIUM_REPAIR_IDS = new Set([
  "power-gap-medium",
  "power-coast-fill",
  "power-gap-long-fill",
  "power-gap-unstable-fill",
  "grade-long-fill",
  "pause-hr",
  "start-ramp",
]);

export function activeRepairEntries(
  log: RepairLogEntryLike[],
): RepairLogEntryLike[] {
  const active: RepairLogEntryLike[] = [];
  for (const entry of log) {
    if (entry.applied.length > 0) {
      active.push(entry);
    } else if (entry.summary.startsWith("撤销修复")) {
      active.pop();
    }
  }
  return active;
}

export function activeAppliedRepairs(
  log: RepairLogEntryLike[],
): AppliedRepairLike[] {
  return activeRepairEntries(log).flatMap((entry) => entry.applied);
}

export function isMediumRepair(item: AppliedRepairLike): boolean {
  return MEDIUM_REPAIR_IDS.has(item.id) || item.title.includes("中置信");
}

// Verified pre-upgrade misuse (record 11, 2026-12-12): the old
// high-confidence auto-repair applied the medium opt-in
// 「仍要插值补功率（真滑行段，中置信可选）」 to 64 points right after
// upload, without the user ticking it, and the log summary it left
// does not contain the words 高置信自动修复已应用. Match that exact
// legacy signature — no source marker, that item, that count, that
// summary text (whitespace-insensitive) — rather than guessing that
// every legacy medium repair was automatic.
function isVerifiedLegacyAutoMisuse(entry: RepairLogEntryLike): boolean {
  if (entry.source !== undefined) return false;
  const compact = entry.summary.replace(/\s+/g, "");
  return (
    compact.includes("仍要插值补功率（真滑行段，中置信可选）64处") &&
    entry.applied.some(
      (item) => item.id === "power-coast-fill" && item.count === 64,
    )
  );
}

export function isAutoMisuseEntry(entry: RepairLogEntryLike): boolean {
  if (!entry.applied.some(isMediumRepair)) return false;
  if (entry.source === "manual" || entry.source === "undo") return false;
  if (entry.source === "auto-high") return true;
  return (
    entry.summary.includes("高置信自动修复已应用") ||
    isVerifiedLegacyAutoMisuse(entry)
  );
}

export interface RepairDisplayState {
  category:
    | "repaired-clean"
    | "repaired-warn"
    | "repaired-fail"
    | "pass"
    | "warn"
    | "fail";
  label: string;
  kind: "ok" | "warn" | "bad";
  hasActiveRepair: boolean;
  mediumEntries: RepairLogEntryLike[];
  autoMisuseEntries: RepairLogEntryLike[];
}

export function repairDisplayState(
  record: RepairRecordLike,
): RepairDisplayState {
  const active = activeRepairEntries(record.repairLog);
  const hasActiveRepair = active.some((entry) => entry.applied.length > 0);
  const mediumEntries = active.filter((entry) =>
    entry.applied.some(isMediumRepair),
  );
  const autoMisuseEntries = mediumEntries.filter(isAutoMisuseEntry);
  // The report is current evidence; the top-level queue copy is only
  // a fallback for older fixtures/reports.
  const verdict = record.report.verdict ?? record.verdict;
  const hasFail =
    verdict === "fail" ||
    record.report.checks.some((check) => check.status === "fail");
  const hasWarn =
    verdict === "warn" ||
    record.report.checks.some((check) => check.status === "warn");

  if (hasActiveRepair && !hasFail && !hasWarn) {
    return {
      category: "repaired-clean",
      label: "已修复",
      kind: "ok",
      hasActiveRepair,
      mediumEntries,
      autoMisuseEntries,
    };
  }
  if (hasActiveRepair && hasFail) {
    return {
      category: "repaired-fail",
      label: "已修复·仍不通过",
      kind: "bad",
      hasActiveRepair,
      mediumEntries,
      autoMisuseEntries,
    };
  }
  if (hasActiveRepair && hasWarn) {
    return {
      category: "repaired-warn",
      label: "已修复·仍有标注",
      kind: "warn",
      hasActiveRepair,
      mediumEntries,
      autoMisuseEntries,
    };
  }
  if (hasFail) {
    return {
      category: "fail",
      label: "不通过",
      kind: "bad",
      hasActiveRepair,
      mediumEntries,
      autoMisuseEntries,
    };
  }
  if (hasWarn) {
    return {
      category: "warn",
      label: "警告",
      kind: "warn",
      hasActiveRepair,
      mediumEntries,
      autoMisuseEntries,
    };
  }
  return {
    category: "pass",
    label: "检查通过",
    kind: "ok",
    hasActiveRepair,
    mediumEntries,
    autoMisuseEntries,
  };
}
