import { describe, expect, test } from "bun:test";
import {
  claimHandoverIds,
  releaseHandoverIds,
  resolveCursorIndex,
  latestRecord, mergeEvidence, statusForTab, cursorPosition,
} from "./firstBatchState";

describe("shared handover busy claim", () => {
  test("a second entry for the same record cannot start in parallel", () => {
    const busy = new Set<number>();
    expect(claimHandoverIds(busy, [7])).toBe(true);
    expect(claimHandoverIds(busy, [7])).toBe(false);
    releaseHandoverIds(busy, [7]);
    expect(claimHandoverIds(busy, [7])).toBe(true);
  });

  test("an overlapping batch claims none of its IDs", () => {
    const busy = new Set([7]);
    expect(claimHandoverIds(busy, [5, 7, 9])).toBe(false);
    expect([...busy]).toEqual([7]);
  });
});

describe("chart cursor sample identity", () => {
  const sample = { recordId: 3, i: 40, elapsedSec: 400 };

  test("the same source sample is found after shown neighbours change", () => {
    expect(
      resolveCursorIndex(
        [
          { i: 0, elapsedSec: 0 },
          { i: 20, elapsedSec: 200 },
          { i: 40, elapsedSec: 400 },
          { i: 60, elapsedSec: 600 },
        ],
        sample,
        3,
      ),
    ).toBe(2);
    expect(
      resolveCursorIndex(
        [
          { i: 0, elapsedSec: 0 },
          { i: 39, elapsedSec: 390 },
          { i: 40, elapsedSec: 400 },
          { i: 41, elapsedSec: 410 },
          { i: 80, elapsedSec: 800 },
        ],
        sample,
        3,
      ),
    ).toBe(2);
  });

  test("nearest elapsed is only the missing-sample fallback", () => {
    expect(
      resolveCursorIndex(
        [
          { i: 0, elapsedSec: 0 },
          { i: 38, elapsedSec: 380 },
          { i: 43, elapsedSec: 430 },
        ],
        sample,
        3,
      ),
    ).toBe(1);
    expect(resolveCursorIndex([{ i: 40, elapsedSec: 400 }], sample, 4)).toBe(0);
    expect(resolveCursorIndex([], sample, 3)).toBeNull();
  });
});

test("older cached schedule cannot replace an imported list row", () => {
  const cached = { id: 7, version: 2, updatedAt: "2026-12-14T10:00:00Z", status: "scheduled" };
  const imported = { ...cached, updatedAt: "2026-12-14T10:00:15Z", status: "uploaded" };
  expect(latestRecord(cached, imported)).toBe(imported);
  expect(latestRecord(imported, cached)).toBe(imported);
});

test("home schedule filter clears when switching to imported then all", () => {
  const exact = statusForTab("done", "scheduled");
  expect(exact).toBe("all");
  expect(statusForTab("all", exact)).toBe("all");
  expect(statusForTab("all", "scheduled")).toBe("all");
});

test("rebuilt metric charts position the nonzero sample using their own scale", () => {
  const points = [{ i: 0, elapsedSec: 0 }, { i: 42, elapsedSec: 5026 }];
  const index = resolveCursorIndex(points, { ...points[1]!, recordId: 3 }, 3)!;
  const t = points[index]!.elapsedSec;
  expect(cursorPosition(t, seconds => seconds / 20)?.left).toBe(251.3);
  expect(cursorPosition(t, seconds => seconds / 40)?.left).toBe(125.65);
});

test("only same-revision evidence can flow back, never queue fields", () => {
  const list = { id: 2, version: 1, updatedAt: "b", held:false, handedOverAt:null, hasCorrected:true, view: 1, summary: 1, verdict: "pass",
    slopeGate: false, status: "uploaded", detailUrl: "kept" };
  const detail = { ...list, detailUrl: "", view: 2, verdict: "warn" };
  expect(mergeEvidence(list, { ...detail, status: "scheduled" })).toBe(list);
  expect(mergeEvidence(list, { ...detail, held: true })).toBe(list);
  expect(mergeEvidence(list, detail)).toEqual({ ...list, view: 2, verdict: "warn" });
  expect(mergeEvidence(list, { ...detail, updatedAt: "a" })).toBe(list);
  expect(mergeEvidence(list, { ...detail, version: 2 })).toBe(list);
});
