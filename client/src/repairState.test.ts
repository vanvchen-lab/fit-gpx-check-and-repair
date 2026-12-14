import { describe, expect, test } from "bun:test";
import {
isAutoMisuseEntry,
repairDisplayState,
type RepairLogEntryLike,
type RepairRecordLike,
} from "./repairState";

const coastFill = {
  id: "power-coast-fill",
  title: "仍要插值补功率（真滑行段，中置信可选）",
  count: 64,
  description: "",
};

// Record 11 as verified 2026-12-12: no source marker, summary left by
// the pre-upgrade auto-repair, user never ticked it.
const legacyMisuse: RepairLogEntryLike = {
  at: "2026-12-12T07:00:00.000Z",
  summary: "仍要插值补功率（真滑行段，中置信可选） 64 处。",
  applied: [coastFill],
};

function record(
  verdict: RepairRecordLike["verdict"],
  checkStatuses: ("pass" | "warn" | "fail")[],
  repairLog: RepairLogEntryLike[],
): RepairRecordLike {
  return {
    verdict,
    report: { checks: checkStatuses.map((status) => ({ status })) },
    repairLog,
  };
}

describe("auto-repair misuse identification", () => {
  test("verified legacy record-11 signature is a misuse", () => {
    expect(isAutoMisuseEntry(legacyMisuse)).toBe(true);
    expect(
      repairDisplayState(record("warn", ["warn"], [legacyMisuse]))
        .autoMisuseEntries,
    ).toHaveLength(1);
  });

  test("the same medium repair ticked by the user is never a misuse", () => {
    expect(isAutoMisuseEntry({ ...legacyMisuse, source: "manual" })).toBe(
      false,
    );
  });

  test("other legacy medium repairs are not guessed to be automatic", () => {
    expect(
      isAutoMisuseEntry({
        ...legacyMisuse,
        summary: "仍要插值补功率（真滑行段，中置信可选） 12 处。",
        applied: [{ ...coastFill, count: 12 }],
      }),
    ).toBe(false);
  });

  test("a medium item under an auto-high source is a misuse", () => {
    expect(
      isAutoMisuseEntry({ ...legacyMisuse, source: "auto-high" }),
    ).toBe(true);
  });
});

describe("repaired badge caliber", () => {
  const manualRepair: RepairLogEntryLike = {
    at: "2026-12-12T09:00:00.000Z",
    summary: "上坡功率短缺口 3 处。",
    applied: [
      { id: "power-gap", title: "上坡功率短缺口", count: 3, description: "" },
    ],
    source: "manual",
  };

  test("all checks pass after a repair -> green 已修复", () => {
    const state = repairDisplayState(
      record("pass", ["pass", "pass"], [manualRepair]),
    );
    expect(state.label).toBe("已修复");
    expect(state.kind).toBe("ok");
  });

  test("warnings remaining stay visible -> 已修复·仍有标注", () => {
    const state = repairDisplayState(
      record("warn", ["pass", "warn"], [manualRepair]),
    );
    expect(state.label).toBe("已修复·仍有标注");
    expect(state.kind).toBe("warn");
  });

  test("undo pops the repair, so the badge cannot stay 已修复", () => {
    const state = repairDisplayState(
      record("warn", ["warn"], [
        manualRepair,
        {
          at: "2026-12-12T09:05:00.000Z",
          summary: "撤销修复，回到上一版",
          applied: [],
          source: "undo",
        },
      ]),
    );
    expect(state.label).toBe("警告");
    expect(state.hasActiveRepair).toBe(false);
  });
});
