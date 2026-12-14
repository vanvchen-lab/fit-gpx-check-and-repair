type Point = {
  t: number;
  distance: number | null;
  speed: number | null;
  grade: number | null;
  power: number | null;
  hr: number | null;
  altitude: number | null;
  cadence: number | null;
};

// The budget limits optional points. Never join GPS gaps. Preserve each
// repair witness up to the emergency payload limit.
export function displaySamples(points: Point[], gps: boolean[], repairs: Iterable<number>,
  timerTimes: number[], budget: number,
  evidence?: {
    worstAtKm: number | null;
    driftSegments: {startKm:number; endKm:number}[];
    perKm: {km:number; problemMeters:number}[];
  } | null) {
  const keep = new Set<number>();
  const segments: (number | null)[] = [];
  const add = (i: number) => { if (i >= 0 && i < points.length) keep.add(i); };
  let segment = 0;
  let event = 0;
  timerTimes.sort((a,b) => a-b);
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = points[i-1];
    if (gps[i] && (!gps[i-1] || (prev && p.t - prev.t > 10))) segment++;
    segments.push(gps[i] ? segment : null);
    if (gps[i] !== gps[i-1] || (prev && (p.t - prev.t > 10 ||
        (p.speed === 0) !== (prev.speed === 0)))) {
      add(i-1); add(i);
    }
    while (event < timerTimes.length && timerTimes[event]! <= p.t) {
      add(i-1); add(i); add(i+1);
      event++;
    }
  }
  add(points.length-1);
  for (const i of repairs) { add(i-1); add(i); add(i+1); }
  if (points.length <= budget) points.forEach((_,i) => add(i));
  // Prefer the report's actual worst location and drift edges. For a
  // kilometre-only finding, preserve real extremes without claiming an
  // exact anomaly location. Keep room for short spikes and route shape.
  if (evidence && keep.size < budget) {
    const limit = keep.size + Math.ceil((budget - keep.size) / 3);
    const targets = [
      ...(evidence.worstAtKm == null ? [] : [evidence.worstAtKm]),
      ...(evidence.driftSegments ?? []).flatMap(d => [d.startKm,d.endKm]),
    ].map(km => km*1000).sort((a,b) => a-b);
    const problems = new Set(evidence.perKm.filter(k => k.problemMeters > 0).map(k => k.km));
    const peaks = new Map<number,number>();
    let next = 0;
    let last = -1;
    for (let i=0; i<points.length; i++) {
      const point = points[i]!;
      if (point.distance == null) continue;
      while (next < targets.length && targets[next]! <= point.distance) {
        if (keep.size < limit) add(i);
        if (keep.size < limit) add(last);
        next++;
      }
      last = i;
      const km = Math.floor(point.distance/1000);
      if (!problems.has(km)) continue;
      const peak = peaks.get(km);
      if (peak == null || Math.abs(point.grade ?? 0) > Math.abs(points[peak]!.grade ?? 0))
        peaks.set(km,i);
    }
    for (const i of peaks.values()) if (keep.size < limit) add(i);
  }
  // Reserve at least a third of the remaining slots for route shape.
  // Per-channel strongest jumps and extrema capture short spikes even
  // when they occur between uniform samples.
  const keys = ["speed","grade","power","hr","altitude","cadence"] as const;
  const windows = Math.floor((budget-keep.size) / (6 * keys.length));
  for (let k = 0; k < windows; k++) {
    const start = Math.floor(k * points.length / windows);
    const end = Math.floor((k+1) * points.length / windows);
    for (const key of keys) {
      let min = Infinity, max = -Infinity, delta = 0;
      let lo = -1, hi = -1, jump = -1;
      for (let i = start; i < end; i++) {
        const v = points[i]![key];
        if (v === null) continue;
        if (v < min) { min = v; lo = i; }
        if (v > max) { max = v; hi = i; }
        const prev = points[i-1]?.[key];
        if (prev != null && Math.abs(v-prev) > delta) {
          delta = Math.abs(v-prev); jump = i;
        }
      }
      add(lo); add(hi); add(jump-1); add(jump);
    }
  }
  const remaining = budget - keep.size;
  for (let i = 0; i < remaining && keep.size < points.length; i++)
    add(Math.floor((i + 0.5) * points.length / remaining));
  // Pathological mandatory sets (e.g. alternating GPS loss) still need a
  // bounded payload. Segment IDs were assigned before thinning, so two
  // separate GPS tracks can never be joined by a dropped boundary.
  const hardLimit = Math.max(2,budget*2);
  if (keep.size > hardLimit) {
    const sorted = [...keep].sort((a,b)=>a-b);
    const limited = new Set<number>();
    for (let i=0;i<hardLimit;i++)
      limited.add(sorted[Math.round(i*(sorted.length-1)/(hardLimit-1))]!);
    return {keep:limited,segments,capped:true};
  }
  return { keep, segments, capped:false };
}
