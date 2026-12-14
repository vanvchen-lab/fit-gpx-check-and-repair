import { describe, expect, test } from "bun:test";
import {
  batchEligibility,
  deliveryStage,
  deliveryStatusLabel,
  executeBatchHandover,
  hardGateFailure,
  type DeliveryRecordLike,
} from "./deliveryRules";

function record(
  overrides: Partial<DeliveryRecordLike> = {},
): DeliveryRecordLike {
  return {
    status: "pending_upload",
    held: false,
    hasCorrected: true,
    verdict: "pass",
    slopeGate: false,
    handedOverAt: null,
    scheduledUploadAt: null,
    report: {
      verdict: "pass",
      slopeGate: false,
      checks: [
        { id: "hr", status: "pass" },
        { id: "gps-integrity", status: "pass" },
        { id: "sdk", status: "pass" },
      ],
      gpsCheck: { status: "pass", evidence: "逐点一致" },
      sdkCheck: { status: "pass", mismatches: [], decodeErrors: [] },
    },
    ...overrides,
  };
}

function warning(handedOverAt: string | null = null): DeliveryRecordLike {
  const base = record({ handedOverAt, verdict: "warn" });
  return {
    ...base,
    report: {
      ...base.report,
      verdict: "warn",
      checks: [
        { id: "hr", status: "warn" },
        { id: "gps-integrity", status: "pass" },
        { id: "sdk", status: "pass" },
      ],
    },
  };
}

describe("explicit batch handover", () => {
  test("three displayed IDs are the only three loaded and run", async () => {
    const loaded: number[] = [];
    const run: number[] = [];
    const result = await executeBatchHandover([3, 5, 8, 5], {
      load: async (id) => {
        loaded.push(id);
        return { record: record() };
      },
      run: async (id) => {
        run.push(id);
        return {
          mode: id === 3 ? "scheduled" : id === 5 ? "immediate" : "queued_fallback",
          message: `record ${id}`,
        };
      },
    });
    expect(loaded).toEqual([3, 5, 8]);
    expect(run).toEqual([3, 5, 8]);
    expect(result.summary).toEqual({
      requested: 3,
      scheduled: 1,
      dispatched: 1,
      waitingRedispatch: 1,
      notHandedOver: 0,
    });
    expect(result.outcome).toBe("partial_failure");
    expect(result.message).toContain("不代表已经导入");
  });

  test("empty ID set executes zero records", async () => {
    let calls = 0;
    const result = await executeBatchHandover([], {
      load: async () => {
        calls += 1;
        return { record: record() };
      },
      run: async () => {
        calls += 1;
        return { mode: "immediate", message: "should not happen" };
      },
    });
    expect(calls).toBe(0);
    expect(result.outcome).toBe("empty");
    expect(result.summary.requested).toBe(0);
  });

  test("a record that became warning after the tap is skipped", async () => {
    const run: number[] = [];
    const result = await executeBatchHandover([1, 2], {
      load: async (id) => ({ record: id === 1 ? warning() : record() }),
      run: async (id) => {
        run.push(id);
        return { mode: "scheduled", message: "scheduled" };
      },
    });
    expect(run).toEqual([2]);
    expect(result.results[0]?.stage).toBe("not_handed_over");
    expect(result.outcome).toBe("partial_failure");
  });

  test("historical handover never rescues warning or failure", () => {
    expect(batchEligibility(warning("2026-12-14T00:00:00.000Z")).eligible).toBe(false);
    const failed = warning("2026-12-14T00:00:00.000Z");
    failed.verdict = "fail";
    failed.report.verdict = "fail";
    expect(batchEligibility(failed).eligible).toBe(false);
  });

  test("every batch qualification is rechecked", () => {
    const cases: DeliveryRecordLike[] = [
      record({ status: "pending_confirm" }),
      record({ held: true }),
      record({ hasCorrected: false }),
      record({ slopeGate: true, report: { ...record().report, slopeGate: true } }),
      record({
        report: {
          ...record().report,
          checks: [{ id: "weather", status: "warn" }],
        },
      }),
      record({
        report: {
          ...record().report,
          gpsCheck: { status: "unavailable", evidence: "无法比对" },
        },
      }),
      record({
        report: {
          ...record().report,
          sdkCheck: { status: "unavailable", decodeErrors: ["SDK 异常"] },
        },
      }),
    ];
    expect(cases.every((item) => !batchEligibility(item).eligible)).toBe(true);
  });

  test("all scheduled/dispatched is success; only fallback is failure", async () => {
    const success = await executeBatchHandover([1, 2], {
      load: async () => ({ record: record() }),
      run: async (id) => ({
        mode: id === 1 ? "scheduled" : "immediate",
        message: "ok",
      }),
    });
    const failure = await executeBatchHandover([1], {
      load: async () => ({ record: record() }),
      run: async () => ({ mode: "queued_fallback", message: "等待重新派发" }),
    });
    expect(success.outcome).toBe("all_success");
    expect(failure.outcome).toBe("all_failure");
    expect(failure.results[0]?.ok).toBe(false);
  });
});

describe("hard gates and delivery stages", () => {
  test("GPS and SDK explicit failures block; SDK unavailable does not", () => {
    const gps = record({
      report: {
        ...record().report,
        gpsCheck: { status: "fail", evidence: "第 4 点不同" },
      },
    });
    const sdk = record({
      report: {
        ...record().report,
        sdkCheck: { status: "fail", mismatches: ["CRC 不一致"] },
      },
    });
    const unavailable = record({
      report: {
        ...record().report,
        sdkCheck: { status: "unavailable", decodeErrors: ["SDK 异常"] },
      },
    });
    expect(hardGateFailure(gps)?.label).toContain("GPS");
    expect(hardGateFailure(sdk)?.label).toContain("SDK");
    expect(hardGateFailure(unavailable)).toBeNull();
    expect(batchEligibility(unavailable).eligible).toBe(false);
  });

  test("handed over, dispatched, waiting and imported stay distinct", () => {
    const scheduled = record({
      status: "scheduled",
      handedOverAt: "2026-12-14T00:00:00.000Z",
      scheduledUploadAt: "2026-12-15T00:00:00.000Z",
    });
    const waiting = record({ handedOverAt: "2026-12-14T00:00:00.000Z" });
    const dispatched = record({
      status: "uploading",
      handedOverAt: "2026-12-14T00:00:00.000Z",
    });
    const imported = record({
      status: "uploaded",
      handedOverAt: "2026-12-14T00:00:00.000Z",
    });
    expect(deliveryStage(scheduled)).toBe("handed_over");
    expect(deliveryStage(waiting)).toBe("waiting_redispatch");
    expect(deliveryStage(dispatched)).toBe("dispatched");
    expect(deliveryStage(imported)).toBe("imported");
    expect(deliveryStatusLabel(waiting)).toBe("等待重新派发");
    expect(deliveryStatusLabel(dispatched)).toContain("已派发");
    expect(deliveryStatusLabel(imported)).toContain("已导入");
  });
});

test("middle load failure preserves both neighbouring outcomes", async () => {
  const result = await executeBatchHandover([1,2,3], {
    load: async id => {
      if (id === 2) throw new Error("broken");
      return { record: record() };
    },
    run: async id => ({ mode: id === 1 ? "immediate" : "scheduled", message: "ok" }),
  });
  expect(result.results.map(r => r.stage)).toEqual(["dispatched","not_handed_over","scheduled"]);
  expect(result.results[1]?.message).toBe("broken");
  expect(result.summary.requested).toBe(3);
  expect(result.outcome).toBe("partial_failure");
});
