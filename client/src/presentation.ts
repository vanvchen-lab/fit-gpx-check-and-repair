export function connected(a: number | null, b: number | null) {
  return a != null && a === b;
}

export function fieldChanged(fields: readonly string[], metric: string) {
  return fields.includes(metric === "speedKmh" ? "speed" : metric);
}

export function kmWindow<T extends { km: number }>(rows: T[], km: number) {
  const index = rows.findIndex(r => r.km === km);
  const start = Math.max(0, Math.min(rows.length - 10, index - 5));
  return rows.slice(start, start + 10);
}

export function problemNeighbours<T extends { km: number; problemMeters: number }>(rows: T[], km: number | null) {
  const problems = rows.filter(r => r.problemMeters > 0);
  return [problems.filter(r => r.km < (km ?? 0)).pop(),
    problems.find(r => r.km > (km ?? -1))] as const;
}

export function meterRuns<T extends { meter: number; problems: string[] }>(rows: T[]) {
  const runs: T[][] = [];
  let previousKey = "";
  for (const row of rows) {
    const key = [...row.problems].sort().join("|");
    const last = runs[runs.length-1];
    if (key && key === previousKey && last && last[last.length-1]!.meter + 1 === row.meter)
      last.push(row);
    else runs.push([row]);
    previousKey = key;
  }
  return runs;
}

export function percentage(meters: number | null, total: number | null) {
  return meters == null || total == null || total <= 0 ? null : 100 * meters / total;
}

export function activityOrder(a: string | null, b: string | null) {
  // FIT summary timestamps use a fixed-width UTC calendar format.
  return a && b ? a.localeCompare(b) : a ? -1 : b ? 1 : 0;
}

export function meterTrend(summary: {
  totalMeters:number; perKm:{problemMeters:number}[];
} | null) {
  const problemMeters = summary && summary.perKm.length && summary.totalMeters > 0
    ? summary.perKm.reduce((sum,row) => sum + row.problemMeters,0) : null;
  return {problemMeters, pct:percentage(problemMeters,summary?.totalMeters ?? null)};
}
