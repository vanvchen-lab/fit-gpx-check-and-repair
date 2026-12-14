// Small pure state rules shared by the first-batch UI entries. They
// are separate from React so the no-parallel-handover and same-sample
// cursor guarantees can be tested without touching a real record.

/** Claim every ID or none. A batch that overlaps an in-flight single
 * handover therefore cannot partially claim and then race it. */
export function claimHandoverIds(busy: Set<number>, ids: number[]): boolean {
  if (ids.some((id) => busy.has(id))) return false;
  ids.forEach((id) => busy.add(id));
  return true;
}

export function releaseHandoverIds(busy: Set<number>, ids: number[]): void {
  ids.forEach((id) => busy.delete(id));
}

export interface CursorSample {
  recordId: number;
  i: number;
  elapsedSec: number;
}

/** Resolve a source-sample identity in the currently shown points.
 * Exact TrackPoint.i wins after metric switches and derived refreshes;
 * nearest elapsed time is only a fallback if that sample disappeared. */
export function resolveCursorIndex(
  points: { i: number; elapsedSec: number }[],
  sample: CursorSample | null,
  recordId: number,
): number | null {
  if (points.length === 0) return null;
  if (!sample || sample.recordId !== recordId) return 0;
  const exact = points.findIndex((point) => point.i === sample.i);
  if (exact >= 0) return exact;
  let nearest = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  points.forEach((point, index) => {
    const distance = Math.abs(point.elapsedSec - sample.elapsedSec);
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  });
  return nearest;
}

type Snapshot = { id: number; version: number; updatedAt: string };

// Detail owns instant evidence. Never copy a cached queue snapshot back
// into the list, even when the same version number was reused after undo.
export function latestRecord<T extends Snapshot>(detail: T, list?: T): T {
  return list && list.id === detail.id && list.updatedAt > detail.updatedAt ? list : detail;
}

export function statusForTab(tab: string, exact: string) {
  if (tab === "queue" && ["pending_upload", "scheduled", "uploading", "upload_failed"].includes(exact)) return exact;
  return "all";
}

export function cursorPosition(
  seconds: number, position: (seconds: number) => number,
) {
  const left = position(seconds);
  return Number.isFinite(left) ? { left, top: 100 } : null;
}

type Evidence = Snapshot & {
  status: string; handedOverAt: string | null; held: boolean; hasCorrected: boolean;
  view: unknown; summary: unknown; verdict: string; slopeGate: boolean };

export function mergeEvidence<T extends Evidence>(row: T, detail: T): T {
  if (row.id !== detail.id || row.version !== detail.version || row.updatedAt !== detail.updatedAt) return row;
  // The projection also includes the stage label and batch eligibility.
  // Refuse a conflicting queue even if two writes shared a millisecond.
  if (row.status !== detail.status || row.held !== detail.held ||
      row.handedOverAt !== detail.handedOverAt || row.hasCorrected !== detail.hasCorrected) return row;
  const { view, summary, verdict, slopeGate } = detail;
  return { ...row, view, summary, verdict, slopeGate };
}
