import { describe, expect, test } from "bun:test";
import {
  filterRowCount,
  planSummaryText,
  summarizeReport,
  unfixableCheckReason,
  type CheckLike,
  type PlanItemLike,
  type ReportRecordLike,
} from "./reportSummary";

function check(
  id: string,
  status: CheckLike["status"],
  evidence = `${id} 证据 3 处，第 12.3 km 处`,
): CheckLike {
  return {
    id,
    title: id,
    status,
    evidence,
    details: [],
    problems: [],
    gate: false,
  };
}

function plan(
  id: string,
  fixable: boolean,
  confidence: PlanItemLike["confidence"],
): PlanItemLike {
  return {
    id,
    title: id,
    count: 4,
    fixable,
    description: "原因说明",
    meterSegments: ["第 12.300–12.420 km"],
    confidence,
    defaultSelected: confidence === "high",
  };
}

function record(
  verdict: ReportRecordLike["verdict"],
  checks: CheckLike[],
  repairPlan: PlanItemLike[],
  repairLog: ReportRecordLike["repairLog"] = [],
): ReportRecordLike {
  return { verdict, report: { checks, repairPlan }, repairLog };
}

describe("report conclusion caliber", () => {
  test("fixable items lead the conclusion, medium ones are 待你确认", () => {
    const s = summarizeReport(
      record(
        "warn",
        [check("slope", "warn"), check("hr", "pass"), check("sdk", "pass")],
        [plan("grade-spike", true, "high"), plan("pause-hr", true, "medium")],
      ),
    );
    expect(s.conclusion).toBe("需要修复 2 项，其中 1 项待你确认勾选");
    expect(s.fixable).toHaveLength(2);
    expect(s.highFixable).toHaveLength(1);
    expect(s.flaggedChecks).toHaveLength(1);
    expect(s.passedChecks).toHaveLength(2);
  });

  test("unfixable warnings are not also counted as 待确认", () => {
    const s = summarizeReport(
      record(
        "warn",
        [
          check("speed-second-jumps", "warn"),
          check("restart-hr-rise", "warn"),
          check("hr", "pass"),
        ],
        [],
      ),
    );
    expect(s.conclusion).toBe("没有可自动修复项");
    // No plan item represents them, so both are 无法自动修复 with reasons,
    // and neither is counted again as 待确认.
    expect(s.unfixableCount).toBe(2);
    expect(s.confirmationCount).toBe(0);
    const first = s.flaggedChecks[0];
    expect(first ? unfixableCheckReason(first) : "").toContain("没有独立真值");
  });

  test("a clean record is simply 无需修复", () => {
    const s = summarizeReport(
      record("pass", [check("hr", "pass"), check("sdk", "pass")], []),
    );
    expect(s.conclusion).toBe("无需修复");
    expect(s.conclusionKind).toBe("ok");
    expect(s.problemRowCount).toBe(0);
  });

  test("annotate-only plan items count as 无法自动修复 without double-counting their check", () => {
    const s = summarizeReport(
      record(
        "warn",
        [check("altitude-cliff", "warn"), check("timer-stop-records", "warn")],
        [plan("altitude-cliff", false, "low")],
      ),
    );
    // altitude-cliff plan item + uncovered timer-stop-records check.
    expect(s.unfixableCount).toBe(2);
    expect(s.confirmationCount).toBe(0);
    expect(s.uncoveredChecks.map((c) => c.id)).toEqual(["timer-stop-records"]);
  });

  test("an ascent mismatch represented by its plan item is counted once", () => {
    const s = summarizeReport(
      record(
        "warn",
        [check("ascent", "warn")],
        [plan("ascent-mismatch", false, "low")],
      ),
    );
    expect(s.unfixableCount).toBe(1);
    expect(s.confirmationCount).toBe(0);
    expect(s.conclusion).toBe("没有可自动修复项");
  });

  test("fail severity wins the conclusion colour", () => {
    const s = summarizeReport(
      record("fail", [check("gps-integrity", "fail")], []),
    );
    expect(s.conclusionKind).toBe("bad");
    expect(s.unfixableCount).toBe(1);
  });

  test("auto-repaired count comes from the active repair log only", () => {
    const s = summarizeReport(
      record("pass", [check("hr", "pass")], [], [
        {
          at: "2026-12-13T00:00:00.000Z",
          summary: "高置信自动修复已应用",
          applied: [
            { id: "power-gap", title: "上坡功率短缺口", count: 3, description: "" },
          ],
          source: "auto-high",
        },
      ]),
    );
    expect(s.autoAppliedCount).toBe(1);
    expect(s.appliedCount).toBe(1);
  });
});

describe("current instant report caliber", () => {
  test("detail report verdict wins over a stale top-level copy", () => {
    const base = record(
      "pass",
      [check("sdk", "fail"), check("hr", "pass")],
      [],
    );
    const s = summarizeReport({
      ...base,
      report: {
        ...base.report,
        verdict: "fail",
        gpsCheck: { status: "pass", evidence: "逐点一致" },
        sdkCheck: { status: "fail", mismatches: ["CRC 不一致"] },
      },
    });
    expect(s.verdict).toBe("fail");
    expect(s.flaggedChecks).toHaveLength(1);
    expect(s.passedChecks).toHaveLength(1);
    expect(s.hardGateFailure?.label).toContain("SDK");
    expect(filterRowCount(s, "problems")).toBe(1);
    expect(filterRowCount(s, "all")).toBe(2);
  });

  test("SDK unavailable is visible but is not a hard failure", () => {
    const base = record("pass", [check("sdk", "warn")], []);
    const s = summarizeReport({
      ...base,
      report: {
        ...base.report,
        verdict: "pass",
        sdkCheck: { status: "unavailable", decodeErrors: ["SDK 异常"] },
      },
    });
    expect(s.sdkUnavailable).toBe(true);
    expect(s.hardGateFailure).toBeNull();
  });
});

describe("report filter counts", () => {
  const s = summarizeReport(
    record(
      "warn",
      [check("slope", "warn"), check("hr", "pass"), check("sdk", "pass")],
      [plan("grade-spike", true, "high"), plan("power-coast", false, "low")],
    ),
  );

  test("只看问题 hides passed checks", () => {
    expect(filterRowCount(s, "problems")).toBe(3);
  });
  test("只看待修复 is fixable plan items only", () => {
    expect(filterRowCount(s, "fixable")).toBe(1);
  });
  test("全部 is every check plus every plan item", () => {
    expect(filterRowCount(s, "all")).toBe(5);
  });
  test("plan summary carries count and km position", () => {
    const item = s.fixable[0];
    expect(item ? planSummaryText(item) : "").toContain("4 处");
    expect(item ? planSummaryText(item) : "").toContain("12.300");
  });
});

import {checkSummaryText} from "./reportSummary";
test("a consistency warning leads with the actual issue, not an unrelated lap summary",()=>{
  const c=check("consistency","warn","圈距离正常");
  c.problems=["GPS 位移速度与记录速度不一致"];
  expect(checkSummaryText(c)).toBe(c.problems[0]!);
  expect(checkSummaryText({...c,status:"pass"})).toBe("圈距离正常");
});
