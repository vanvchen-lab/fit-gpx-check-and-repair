import { describe, expect, test, spyOn } from "bun:test";
import {
analyzeFit,
parseFit,
recomputeCrcs,
insertWeatherConditions,
buildTrackDetail,
fitCrc,
selectHighConfidenceAutoRepairIds,
type RepairPlanItem,
} from "./fit";

function item(
  id: string,
  title: string,
  confidence: RepairPlanItem["confidence"],
  defaultSelected: boolean,
): RepairPlanItem {
  return {
    id,
    title,
    count: 1,
    fixable: true,
    description: "",
    meterSegments: [],
    confidence,
    defaultSelected,
  };
}

describe("high-confidence automatic repair selection", () => {
  test("never selects medium opt-ins, even if mislabelled high", () => {
    const plan = [
      item("power-gap", "上坡功率短缺口", "high", true),
      item("hr-spike", "心率单点跳变尖峰", "high", true),
      item(
        "power-coast-fill",
        "仍要插值补功率（真滑行段，中置信可选）",
        "medium",
        false,
      ),
      // Regression guard for the reported misuse: the allowlist must
      // still reject this id if a future plan accidentally labels it
      // high-confidence and default-selected.
      item("power-coast-fill", "真滑行补功率", "high", true),
      item("grade-long-fill", "以海拔推算改坡度", "high", true),
      item("power-gap-long-fill", "长缺口补功率", "high", true),
      item("power-gap-unstable-fill", "突变缺口补功率", "high", true),
      item("pause-hr", "暂停中心率冻结重构", "high", true),
      item("start-ramp", "起步速度平滑", "high", true),
      item("grade-spike", "坡度与海拔对不上", "medium", false),
      item("pause-zero", "暂停段归零", "high", false),
    ];

    expect(selectHighConfidenceAutoRepairIds(plan)).toEqual([
      "power-gap",
      "hr-spike",
    ]);
  });
});

// ---- 2026-12-13 misses: synthetic FIT samples (never stock records) ----
// Minimal FIT encoder: file_id / device_info / event / record, correct
// CRCs via the module's own fitCrc, so analyzeFit runs end to end.

type FieldSpec = [num: number, size: number, baseType: number, value: number];

function definition(local: number, globalNum: number, fields: FieldSpec[]): number[] {
  const out = [0x40 | local, 0, 0, globalNum & 0xff, (globalNum >> 8) & 0xff, fields.length];
  for (const [num, size, baseType] of fields) out.push(num, size, baseType);
  return out;
}

function dataMessage(local: number, fields: FieldSpec[]): number[] {
  const out = [local];
  for (const [, size, , value] of fields) {
    let v = Math.round(value) >>> 0;
    for (let i = 0; i < size; i++) {
      out.push(v & 0xff);
      v = Math.floor(v / 256);
    }
  }
  return out;
}

interface TestSample {
  t: number;
  kmh: number;
  distanceM: number;
  hr: number;
  cadence: number;
  power: number;
  altitude: number;
  lat: number;
  lon: number;
}

const T0 = 1_100_000_000; // FIT epoch seconds

function buildFit(
  samples: TestSample[],
  events: { t: number; type: number }[] = [],
  sensors: { index: number; type: number; source: number }[] = [],
  serial: number | null = null,
  omitGrade = false,
  includeProduct = false,
  preserveOrder = false,
  omitMain = false,
): Uint8Array {
  const bytes: number[] = [];
  const fileId: FieldSpec[] = [
    [0, 1, 0x00, 4], // type = activity
    [1, 2, 0x84, 1], // manufacturer Garmin
    [2, 2, 0x84, 4962],
    ...(includeProduct ? [[8,20,7,0] as FieldSpec] : []),
    ...(serial !== null ? [[3, 4, 0x86, serial] as FieldSpec] : []),
    [4, 4, 0x86, T0],
  ];
  bytes.push(...definition(0, 0, fileId), ...dataMessage(0, fileId));
  const device = (index: number, type: number, source: number): FieldSpec[] => [
    [253, 4, 0x86, T0],
    [0, 1, 0x02, index],
    [1, 1, 0x02, type],
    [2, 2, 0x84, 1],
    [4, 2, 0x84, index === 0 ? 4962 : 1000 + index],
    ...(includeProduct ? [[27,20,7,0] as FieldSpec] : []),
    [25, 1, 0x00, source],
  ];
  bytes.push(...definition(1, 23, device(0, 0, 5)));
  if (!omitMain) bytes.push(...dataMessage(1, device(0, 0, 5)));
  for (const s of sensors) bytes.push(...dataMessage(1, device(s.index, s.type, s.source)));
  const event = (t: number, type: number): FieldSpec[] => [
    [253, 4, 0x86, t],
    [0, 1, 0x00, 0], // timer
    [1, 1, 0x00, type],
  ];
  bytes.push(...definition(2, 21, event(T0, 0)));
  const record = (s: TestSample): FieldSpec[] => [
    [253, 4, 0x86, s.t],
    [0, 4, 0x85, (s.lat * 2 ** 31) / 180],
    [1, 4, 0x85, (s.lon * 2 ** 31) / 180],
    [2, 2, 0x84, (s.altitude + 500) * 5],
    [3, 1, 0x02, s.hr],
    [4, 1, 0x02, s.cadence],
    [5, 4, 0x86, s.distanceM * 100],
    [6, 2, 0x84, (s.kmh / 3.6) * 1000],
    [7, 2, 0x84, s.power],
    ...(omitGrade ? [] : [[9, 2, 0x83, 0] as FieldSpec]),
  ];
  const first = samples[0];
  if (!first) throw new Error("empty sample");
  bytes.push(...definition(3, 20, record(first)));
  const timeline = [
    ...events.map((e) => ({ t: e.t, bytes: dataMessage(2, event(e.t, e.type)) })),
    ...samples.map((s) => ({ t: s.t, bytes: dataMessage(3, record(s)) })),
  ];
  if (!preserveOrder) timeline.sort((a,b) => a.t-b.t);
  for (const item of timeline) bytes.push(...item.bytes);
  const header = [12, 0x20, 0x54, 0x08, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54];
  const size = bytes.length;
  header[4] = size & 0xff;
  header[5] = (size >> 8) & 0xff;
  header[6] = (size >> 16) & 0xff;
  header[7] = (size >> 24) & 0xff;
  const all = new Uint8Array([...header, ...bytes, 0, 0]);
  const crc = fitCrc(all, 0, 12 + size);
  all[12 + size] = crc & 0xff;
  all[13 + size] = (crc >> 8) & 0xff;
  return all;
}

class Track {
  t = T0;
  distanceM = 0;
  samples: TestSample[] = [];
  push(over: Partial<TestSample> = {}) {
    const kmh = over.kmh ?? 25;
    this.samples.push({
      t: this.t,
      kmh,
      distanceM: this.distanceM,
      hr: 150,
      cadence: kmh > 0 ? 85 : 0,
      power: kmh > 0 ? 150 : 0,
      altitude: 100,
      lat: 41.9 + this.distanceM / 111_000,
      lon: 3.1,
      ...over,
    });
    this.t += 1;
    this.distanceM += kmh / 3.6;
  }
  ride(seconds: number, fn: (i: number) => Partial<TestSample> = () => ({})) {
    for (let i = 0; i < seconds; i++) this.push(fn(i));
  }
}

function checkOf(bytes: Uint8Array, id: string) {
  const { report } = analyzeFit(bytes);
  const found = report.checks.find((c) => c.id === id);
  if (!found) throw new Error(`check ${id} missing from report`);
  return { report, check: found };
}

describe("2026-12-13 missed checks", () => {
  test("speed one-second jumps warn with counts and position; steady passes", () => {
    const jumpy = new Track();
    jumpy.ride(400, (i) => (i > 0 && i % 40 === 0 ? { kmh: 10 } : {}));
    const { check, report } = checkOf(buildFit(jumpy.samples), "speed-second-jumps");
    expect(check.status).toBe("warn");
    expect(check.details.join("\n")).toContain(">10 km/h 共");
    expect(check.details.join("\n")).toContain("最大一秒");
    expect(check.details.join("\n")).toContain("km 处");
    // Annotate-only: no repair-plan item, existing checks still present.
    expect(report.repairPlan.some((i) => i.id === "speed-second-jumps")).toBe(false);
    for (const id of ["slope", "altitude-cliff", "synthetic", "pause-hr-recovery", "critical-grade"]) {
      expect(report.checks.some((c) => c.id === id)).toBe(true);
    }
    const steady = new Track();
    steady.ride(400);
    const ok = checkOf(buildFit(steady.samples), "speed-second-jumps").check;
    expect(ok.status).toBe("pass");
    expect(ok.details.join("\n")).toContain(">5 km/h 共 0 处");
  });

  test("restart HR rebound and frozen timer-stop records both warn", () => {
    const track = new Track();
    track.ride(600, () => ({ hr: 146 }));
    const stopT = track.t;
    const frozen = { distanceM: track.distanceM, lat: 41.9 + track.distanceM / 111_000 };
    for (let i = 0; i <= 300; i++) {
      const hr = i <= 180 ? 146 - (27 * i) / 180 : 119 + (9 * (i - 180)) / 120;
      track.push({ kmh: 0, hr: Math.round(hr), ...frozen });
    }
    const startT = stopT + 300;
    track.ride(400, (i) => ({ hr: Math.round(i < 60 ? 128 + (22 * (i + 1)) / 60 : 150) }));
    const bytes = buildFit(track.samples, [
      { t: stopT, type: 1 },
      { t: startT, type: 0 },
    ]);
    const restart = checkOf(bytes, "restart-hr-rise").check;
    expect(restart.status).toBe("warn");
    const text = restart.details.join("\n");
    expect(text).toContain("停前心率 146");
    expect(text).toContain("静止最低 119");
    expect(text).toContain("重启时 128");
    expect(text).toContain("自己涨回 128");
    const timer = checkOf(bytes, "timer-stop-records").check;
    expect(timer.status).toBe("warn");
    expect(timer.details.join("\n")).toContain("record 301 条");
    expect(timer.details.join("\n")).toContain("距离范围 0 米");
    const noEvents = new Track();
    noEvents.ride(300);
    expect(checkOf(buildFit(noEvents.samples), "timer-stop-records").check.status).toBe("pass");
  });

  test("sensor completeness is a pass-status report hint", () => {
    const track = new Track();
    track.ride(300);
    const missing = checkOf(buildFit(track.samples), "sensor-device-completeness").check;
    expect(missing.status).toBe("pass");
    const text = missing.details.join("\n");
    expect(text).toContain("没有心率带 device_info");
    expect(text).toContain("没有功率计 device_info");
    expect(text).toContain("没有踏频传感器 device_info");
    expect(text).toContain("序列号：无");
    expect(text).toContain("温度：无");
    expect(text).toContain("gps_accuracy：无");
    const complete = checkOf(
      buildFit(track.samples, [], [
        { index: 1, type: 120, source: 1 },
        { index: 2, type: 11, source: 1 },
        { index: 3, type: 122, source: 1 },
      ], 123456),
      "sensor-device-completeness",
    ).check;
    expect(complete.details.join("\n")).toContain("序列号：有");
    expect(complete.details.join("\n")).not.toContain("但没有");
    expect(complete.notices ?? []).toEqual([]);
  });

  test("synthetic details gain clamping and cadence-median hints only", () => {
    const track = new Track();
    track.ride(10_500, (i) => ({
      hr: 150 + Math.round(4 * Math.sin(i / 50)),
      cadence: i % 10 === 9 ? 60 : 96,
    }));
    const { check } = checkOf(buildFit(track.samples), "synthetic");
    const text = check.details.join("\n");
    expect(text).toContain("疑似生成时对心率通道限幅");
    expect(text).toContain("|Δ踏频| >30 rpm 共");
    expect(text).toContain("踩踏踏频偏高");
    expect(text).toContain("中位数 96");
  });

  test("critical grade locates >=13.5% 100 m windows and 50 m extremes", () => {
    const track = new Track();
    for (let d = 0; d <= 3000; d++) {
      const altitude =
        d < 1000 ? 100 : d <= 1050 ? 100 + 0.18 * (d - 1000) : d <= 1100 ? 109 + 0.1 * (d - 1050) : 114;
      track.push({ kmh: 3.6, distanceM: d, altitude, lat: 41.9 + d / 111_000 });
    }
    const { check } = checkOf(buildFit(track.samples), "critical-grade");
    expect(check.status).toBe("pass");
    const text = [...check.details, ...(check.notices ?? [])].join("\n");
    expect(text).toContain("≥13.5% 窗口定位");
    expect(text).toContain("1.000 km");
    expect(text).toContain("+14.00%");
    expect(text).toContain("50 米窗口最大坡度 +18.0%");
    expect(text).toContain("50 米窗口最小坡度");
  });
});

test("track preserves GPS gaps, spikes, repair neighbours and timer edges under budget", () => {
  const ride = new Track();
  ride.ride(4000,i => ({
    ...(i >= 987 && i < 1001 ? {lat: 0x7fffffff*180/2**31} : {}),
    hr: i === 555 ? 211 : 143,
  }));
  const events = [{t:T0+1787,type:1},{t:T0+1819,type:0}];
  const before = buildFit(ride.samples,events);
  ride.samples[2132]!.power = 193;
  const track = buildTrackDetail(buildFit(ride.samples,events),before);
  const rows = new Map(track.points.map(p => [p.i,p]));
  expect(track.points.length).toBeLessThanOrEqual(1500);
  for (const i of [0,555,986,987,1000,1001,1786,1787,1818,1819,2131,2132,2133,3999])
    expect(rows.has(i)).toBe(true);
  expect(rows.get(986)?.gpsSegmentId).toBe(1);
  expect(rows.get(987)?.gpsSegmentId).toBeNull();
  expect(rows.get(1001)?.gpsSegmentId).toBe(2);
  expect(rows.get(2132)?.repairedFields).toEqual(["power"]);
  expect(track.gradeSource).toBe("recorded");
});

test("derived grade is display only and does not mutate FIT", () => {
  const ride = new Track();
  ride.ride(300,i => ({altitude:100+i*0.2}));
  const bytes = buildFit(ride.samples,[],[],null,true);
  const copy = bytes.slice();
  const track = buildTrackDetail(bytes,null);
  expect(track.gradeSource).toBe("derived");
  expect(track.points.some(p => (p.grade ?? 0)>1)).toBe(true);
  expect(track.points.every(p => p.recordedGrade === null && !p.repaired)).toBe(true);
  expect(bytes).toEqual(copy);
});

test("budget prioritizes report coordinates without inventing a GPS bridge over a recording gap", () => {
  const ride = new Track();
  ride.ride(3000, i => ({distanceM:i*5,t:T0+i+(i>=2234?30:0)}));
  const input = buildFit(ride.samples);
  const summary = analyzeFit(input).report.meterSummary!;
  const view = buildTrackDetail(input,null,{...summary,worstAtKm:3.511});
  const points = new Map(view.points.map(p=>[p.i,p]));
  expect(points.has(702) && points.has(703)).toBe(true);
  expect(points.get(2233)?.gpsSegmentId).toBe(1);
  expect(points.get(2234)?.gpsSegmentId).toBe(2);
  expect(view.points.length).toBeLessThanOrEqual(1500);
});

import { Actions, loadRecordOut, runUploadBranch } from "./actions";
import { fixture } from "./memoryFixture";
import { runSdkCheck, withSdkCheck } from "./sdk";
import { withGpsIntegrityCheck } from "./fit";

function prepared(mode:"clean"|"warn"|"pause"|"spike"="warn") {
  const t = new Track();
  t.ride(720,i => ({
    kmh:mode==="clean" ? Math.min(25,i*2,(719-i)*2) : 25,
    hr:mode==="spike" && i===333 ? 201 : 150,
  }));
  const raw = buildFit(t.samples,mode==="pause" ? [{t:T0+680,type:1},{t:T0+714,type:0}] : [],[],null,false,true);
  const checked = analyzeFit(raw);
  const bytes = checked.corrected!;
  const report = withGpsIntegrityCheck(withSdkCheck(checked.report,runSdkCheck(bytes,checked.report,false)),raw,bytes);
  return {
    originalData:Buffer.from(raw),correctedData:Buffer.from(bytes),
    reportJson:JSON.stringify(report),summaryJson:JSON.stringify(report.summary),
    verdict:report.verdict,slopeGate:report.slopeGate,
  };
}

const due = {status:"scheduled" as const,scheduledUploadAt:new Date(1000),handedOverAt:new Date(0)};
function attempt(message:string) {
  const id = /attemptId=([a-f0-9-]{36})/.exec(message)?.[1];
  if (!id) throw new Error("no attempt in task");
  return id;
}

test("time precision: same-second motion affects adjacent pairs, never the formal verdict", () => {
  const ride = new Track();
  ride.ride(200,i=>({t:T0+Math.floor(i/2),kmh:28.8,distanceM:i*4,lat:41.9+i*4/111000}));
  const input = buildFit(ride.samples);
  const before = input.slice();
  const check = checkOf(input,"consistency").check;
  const track = buildTrackDetail(input,null);
  expect(track.duplicateSeconds).toEqual({seconds:100,extra:100,moving:100,
    adjacent:{count:99,different:99},firstPerSecond:{count:99,different:0}});
  expect(track.points[1]?.secondIndex).toBe(2);
  expect(track.points[1]?.secondCount).toBe(2);
  expect(check.status).toBe("warn");
  expect(checkOf(input,"consistency").check).toEqual(check);
  expect(input).toEqual(before);
});

test("manual tap and two due polls can dispatch only one task for a scheduled warning",async()=>{
  const {ctx,insert,calls,read,messages,sql}=fixture();
  const row=prepared();
  expect(row.verdict).toBe("warn");
  insert(1,{...row,...due});
  await Promise.allSettled([Actions.fireDueScheduledUploads.handler(ctx,{}),
    Actions.fireScheduledUpload.handler(ctx,{id:1}),runUploadBranch(ctx,1,"manual")]);
  expect(calls).toEqual(["reportUploadResult"]);
  const id=attempt(messages[0]!);
  expect(read()[0]?.uploadTaskId).toBe("fit-v1:"+id+":fake");
  expect(read()[0]?.status).toBe("uploading");
  await expect(Actions.deleteRecord.handler(ctx,{id:1})).rejects.toThrow("不能删除");
  await expect(Actions.getCorrectedFile.handler(ctx,{id:1,attemptId:crypto.randomUUID()})).rejects.toThrow();
  expect((await Actions.getCorrectedFile.handler(ctx,{id:1,attemptId:id})).gpsCheck.status).toBe("pass");
  sql.close();
});

test("manual, automatic, batch use one atomic claim and keep explicit manual warning authority",async()=>{
  const {ctx,insert,calls,read,sql}=fixture();
  const row=prepared("clean");
  expect(row.verdict).toBe("pass");
  insert(1,row);
  await Promise.allSettled((["batch","automatic","manual"] as const).map(s=>runUploadBranch(ctx,1,s)));
  expect(calls).toHaveLength(1);
  insert(2,{...prepared(),status:"pending_confirm"});
  await runUploadBranch(ctx,2,"manual");
  expect(read()[1]?.status).toBe("uploading");
  expect(calls).toHaveLength(2);
  sql.close();
});

test("repeated first failure uses one retry UUID, stale results and wrong notices cannot win",async()=>{
  const {ctx,insert,calls,messages,read,sql}=fixture();
  insert(1,prepared());
  await runUploadBranch(ctx,1,"manual");
  const first=attempt(messages[0]!);
  const callback=(attemptId:string|undefined,success:boolean)=>
    Actions.reportUploadResult.handler(ctx,{id:1,attemptId,success});
  await Promise.all([callback(first,false),callback(first,false)]);
  expect(calls).toEqual(["reportUploadResult","reportUploadResult"]);
  const second=attempt(messages[1]!);
  expect(second).not.toBe(first);
  const before=read();
  for(const stale of [first,undefined]) for(const result of [true,false])
    expect((await callback(stale,result)).outcome).toBe("ignore");
  expect(read()).toEqual(before);
  await Promise.all([callback(second,true),callback(second,true)]);
  expect(read()[0]?.status).toBe("uploaded");
  expect(calls).toEqual(["reportUploadResult","reportUploadResult","reportSuccessNotifyResult"]);
  expect(attempt(messages[2]!)).toBe(second);
  await Actions.reportSuccessNotifyResult.handler(ctx,{id:1,attemptId:first,wechatSuccess:false,sideChatSuccess:false});
  expect(read()[0]?.successWechatNotifyError).toBeNull();
  await Actions.reportSuccessNotifyResult.handler(ctx,{id:1,attemptId:second,wechatSuccess:true,sideChatSuccess:true});
  expect(read()[0]?.successWechatNotifiedAt).toBeInstanceOf(Date);
  sql.close();
});

test("legacy failure claims one tagged retry and concurrent final callbacks notify once",async()=>{
  const {ctx,insert,calls,messages,read,sql}=fixture();
  insert(1,{...prepared(),status:"uploading",uploadStartedAt:new Date(),uploadTaskId:"old-platform-task"});
  await Actions.reportUploadResult.handler(ctx,{id:1,success:false});
  const attemptId=attempt(messages[0]!);
  const fail=()=>Actions.reportUploadResult.handler(ctx,{id:1,success:false,attemptId});
  await Promise.all([fail(),fail()]);
  expect(calls).toEqual(["reportUploadResult","reportWechatNotifyResult"]);
  expect(attempt(messages[1]!)).toBe(attemptId);
  expect(read()[0]?.status).toBe("upload_failed");
  expect(read()[0]?.uploadRetryCount).toBe(1);
  sql.close();
});

test("retry dispatch error finalizes once, no parallel legacy task can overwrite it",async()=>{
  const {ctx,insert,calls,read,sql,agent}=fixture();
  insert(1,{...prepared(),status:"uploading",uploadStartedAt:new Date()});
  agent.failImport=true;
  await Actions.reportUploadResult.handler(ctx,{id:1,success:false});
  await Actions.reportUploadResult.handler(ctx,{id:1,success:true});
  expect(calls).toEqual(["reportUploadResult","reportWechatNotifyResult"]);
  expect(read()[0]?.status).toBe("upload_failed");
  sql.close();
});

test("over 30 minute redispatch replaces stale attempt, success/failure race has one winner",async()=>{
  const {ctx,insert,calls,read,sql,messages}=fixture();
  insert(1,{...prepared(),status:"uploading",uploadRetryCount:1,uploadStartedAt:new Date(0)});
  await runUploadBranch(ctx,1,"manual");
  const attemptId=attempt(messages[0]!);
  await Promise.all([true,false].map(success=>Actions.reportUploadResult.handler(ctx,{id:1,attemptId,success})));
  expect(calls).toHaveLength(2);
  expect(calls[1]).toBe(read()[0]?.status==="uploaded" ? "reportSuccessNotifyResult" : "reportWechatNotifyResult");
  sql.close();
});

test("repair, undo and recheck cannot commit over a due claim",async()=>{
  const network=spyOn(globalThis,"fetch").mockRejectedValue(new Error("offline"));
  try {
    for(const op of ["repairRecord","undoRepair","recheckRecord"] as const) {
      const {ctx,insert,read,sql,calls,hook}=fixture();
      const row=prepared("spike");
      insert(1,{...row,...due,previousData:row.correctedData,previousFilename:"prev.fit",version:2});
      let claimed:ReturnType<typeof read> | undefined;
      hook.beforeUpdate = () => {
        sql.exec("UPDATE fit_records SET status='uploading', upload_task_id='claimed' WHERE id=1");
        claimed=read();
      };
      const edit = op==="repairRecord" ? Actions.repairRecord.handler(ctx,{id:1,selectedIds:["hr-spike"]}) :
        Actions[op].handler(ctx,{id:1});
      await expect(edit).rejects.toThrow("记录已变化");
      expect(claimed).toBeDefined();
      expect(read()).toEqual(claimed!);
      expect(calls).toEqual([]);
      sql.close();
    }
  } finally { network.mockRestore(); }
});

test("uncompensated manual change returns a revision-bound preview without writing",async()=>{
  const {ctx,insert,read,sql,calls}=fixture();
  insert(1,prepared("pause"));
  const before=read();
  const result=await Actions.repairRecord.handler(ctx,{id:1,selectedIds:["pause-zero"]});
  expect(result.result).toBeNull();
  expect(result.distanceConfirmation).toHaveLength(64);
  expect(read()).toEqual(before);
  expect(calls).toEqual([]);
  sql.exec("UPDATE fit_records SET version=version+1 WHERE id=1");
  const changed=read();
  const again=await Actions.repairRecord.handler(ctx,{id:1,selectedIds:["pause-zero"],distanceConfirmation:result.distanceConfirmation});
  expect(again.distanceConfirmation).not.toBe(result.distanceConfirmation);
  expect(read()).toEqual(changed);
  sql.close();
});

test("preview confirmation commits once, preserves original and supports undo with unchanged trigger",async()=>{
  const network=spyOn(globalThis,"fetch").mockRejectedValue(new Error("offline"));
  const {ctx,insert,read,sql,calls}=fixture();
  try {
    const input=prepared("pause");
    const trigger=new Date((T0+719+631065600+300)*1000);
    insert(1,{...input,...due,scheduledUploadAt:trigger});
    const args={id:1,selectedIds:["pause-zero"],expectedUpdatedAt:read()[0]!.updatedAt.toISOString()};
    const preview=await Actions.repairRecord.handler(ctx,args);
    expect(preview.result).toBeNull();
    const confirmed={...args,distanceConfirmation:preview.distanceConfirmation};
    const saved=await Actions.repairRecord.handler(ctx,confirmed);
    expect(saved.result?.version).toBe(2);
    expect(read()[0]?.originalData).toEqual(input.originalData);
    expect(read()[0]?.status).toBe("scheduled");
    expect(read()[0]?.scheduledUploadAt).toEqual(trigger);
    expect(read()[0]?.handedOverAt).toEqual(due.handedOverAt);
    await expect(Actions.repairRecord.handler(ctx,confirmed)).rejects.toThrow("记录已变化");
    await Actions.undoRepair.handler(ctx,{id:1});
    expect(read()[0]?.scheduledUploadAt).toEqual(trigger);
    expect(read()[0]?.version).toBe(1);
    await Actions.recheckRecord.handler(ctx,{id:1});
    expect(read()[0]?.scheduledUploadAt).toEqual(trigger);
    expect(read()[0]?.handedOverAt).toEqual(due.handedOverAt);
    expect(calls).toEqual([]);
  } finally { network.mockRestore(); sql.close(); }
});

test("scheduled begin claims once and never grants early, held, or unauthorized records",async()=>{
  const {ctx,insert,read,sql,calls}=fixture();
  const row=prepared();
  insert(1,{...row,...due});
  insert(2,{...row,...due,held:true});
  insert(3,{...row,...due,handedOverAt:null});
  insert(4,{...row,...due,scheduledUploadAt:new Date(Date.now()+3600000)});
  const begin=(id:number)=>Actions.beginScheduledUpload.handler(ctx,{id});
  for (const id of [2,3,4]) expect((await begin(id)).proceed).toBe(false);
  const claims=await Promise.all([begin(1),begin(1)]);
  expect(claims.filter(c=>c.proceed)).toHaveLength(1);
  const attemptId=claims.find(c=>c.proceed)?.attemptId;
  expect(attemptId).toHaveLength(36);
  await Actions.fireDueScheduledUploads.handler(ctx,{});
  expect(calls).toEqual([]);
  expect(read().map(r=>r.status)).toEqual(["uploading","scheduled","scheduled","scheduled"]);
  await Actions.reportUploadResult.handler(ctx,{id:1,success:true,attemptId});
  expect(calls).toEqual(["reportSuccessNotifyResult"]);
  sql.close();
});

test("same-second duplicate coordinates and reversed timestamps do not fabricate a speed comparison",()=>{
  const ride=new Track();
  ride.ride(4,i=>({t:T0+(i<2?1:0),lat:42,lon:3}));
  const bytes=buildFit(ride.samples,[],[],null,false,false,true);
  expect(checkOf(bytes,"consistency").check.problems.join(" ")).toContain("时间倒退");
  const d=buildTrackDetail(bytes,null).duplicateSeconds;
  expect(d?.moving).toBe(0);
  expect(d?.adjacent.count).toBe(0);
  expect(d?.firstPerSecond.count).toBe(0);
});

test("100% completed import survives stale failure delivered after a 30 minute redispatch",async()=>{
  const {ctx,insert,read,sql,calls,messages}=fixture();
  insert(1,{...prepared(),status:"uploading",uploadTaskId:"old",uploadStartedAt:new Date(1)});
  await runUploadBranch(ctx,1,"manual");
  const id=attempt(messages[0]!);
  await Actions.reportUploadResult.handler(ctx,{id:1,attemptId:id,success:true,detailUrl:"winner"});
  const saved=read();
  await Actions.reportUploadResult.handler(ctx,{id:1,success:false});
  await Actions.reportWechatNotifyResult.handler(ctx,{id:1,success:false,sideChatSuccess:false});
  expect(read()).toEqual(saved);
  expect(calls).toEqual(["reportUploadResult","reportSuccessNotifyResult"]);
  sql.close();
});

test("new attempt cannot be claimed using stale state after an intervening revision",async()=>{
  const {ctx,insert,read,sql,calls,hook}=fixture();
  insert(1,prepared());
  hook.beforeUpdate=()=>sql.exec("UPDATE fit_records SET version=version+1 WHERE id=1");
  await expect(runUploadBranch(ctx,1,"manual")).rejects.toThrow("记录已变化");
  expect(read()[0]?.handedOverAt).toBeNull();
  expect(read()[0]?.status).toBe("pending_upload");
  expect(calls).toEqual([]);
  sql.close();
});

import { batchEligibility, deliveryStatusLabel } from "./deliveryRules";
import { summarizeReport } from "../../client/src/reportSummary";
import { meterTrend } from "../../client/src/presentation";
import { noticeCounts } from "../../client/src/queueState";

test("light list preserves four-page fields, card evidence, trend and batch eligibility", async () => {
  const {ctx,insert,sql,calls} = fixture();
  try {
    const clean = prepared("clean");
    const warning = prepared("spike");
    insert(1,clean);
    insert(2,{...warning,...due,scheduleState:"created"});
    insert(3,{...clean,status:"uploaded",successWechatNotifiedAt:new Date(1000),
      sideChatNotifyError:"未送达",detailUrl:"https://example.invalid/3"});
    insert(4,{...clean,status:"upload_failed",uploadError:"失败",wechatNotifyError:"失败"});
    insert(5,{...warning,status:"pending_confirm",held:true,previousFilename:"old.fit",
      repairLogJson:JSON.stringify([{at:"2026",summary:"修复",source:"manual",
        applied:[{id:"hr-spike",count:1,title:"心率",description:"尖峰"}]}])});
    insert(6,{...clean,status:"cancelled"});
    insert(7,{...clean,status:"uploading"});
    const legacy = JSON.parse(clean.reportJson);
    delete legacy.gpsCheck;
    insert(8,{...clean,reportJson:JSON.stringify(legacy)});
    const result = Actions.listRecords.response.parse(await Actions.listRecords.handler(ctx,{limit:100}));
    expect(result.counts).toEqual({pendingUpload:2,pendingConfirm:1,scheduled:1,
      uploaded:1,uploadFailed:1,cancelled:1,uploading:1});
    expect([result.autoHandover,result.autoRepairHigh,result.lastTestNotifyAt,result.lastTestNotifyResult])
      .toEqual([false,true,null,null]);
    expect(result.records.map(r=>r.id)).toEqual([8,7,6,5,4,3,2,1]);
    for (const card of result.records) {
      const full = (await loadRecordOut(ctx,card.id))!;
      const info = summarizeReport(full);
      const m = full.report.meterSummary;
      const {view,summary,...fields} = card;
      expect(full).toMatchObject(fields);
      expect(full.summary).toMatchObject(summary);
      expect(view.eligible).toBe(batchEligibility(full).eligible);
      expect(view.statusLabel).toBe(deliveryStatusLabel(full));
      expect(view).toMatchObject({fixable:info.fixable.length,appliedCount:info.appliedCount,
        unfixableCount:info.unfixableCount,confirmationCount:info.confirmationCount,
        conclusion:info.conclusion, hardFailure:info.hardGateFailure?.reason ?? null});
      expect(view.trend).toMatchObject(meterTrend(m));
      expect(view.problems).toEqual(m?.perKm.map(k=>k.problemMeters) ?? []);
      expect(view.elevation).toEqual(m?.perKm.map(k=>k.ascentM-k.descentM) ?? []);
    }
    expect(result.records[0]?.view.gpsPassed).toBe(true);
    expect(result.records[6]?.scheduleTriggerBeijing).toBeTruthy();
    expect(noticeCounts(result.records,true)).toEqual({sent:0,failed:1,unknown:1});
    expect(noticeCounts(result.records,false)).toEqual({sent:1,failed:1,unknown:0});
    expect(calls).toEqual([]);
  } finally { sql.close(); }
});

test("compact list distinguishes GPS, SDK failure, unavailable and missing file", async () => {
  const {ctx,insert,sql,calls} = fixture();
  try {
    const row = prepared("clean");
    const report = JSON.parse(row.reportJson);
    insert(1, row);
    insert(2, {...row, correctedData:null});
    insert(3, {...row, reportJson:JSON.stringify({...report, sdkCheck:{status:"unavailable"}})});
    insert(4, {...row, reportJson:JSON.stringify({...report, sdkCheck:{status:"fail"}})});
    insert(5, {...row, reportJson:JSON.stringify({...report, gpsCheck:{status:"fail"}})});
    const {records} = Actions.listRecords.response.parse(await Actions.listRecords.handler(ctx,{limit:100}));
    expect(records.map(r=>r.view.eligible)).toEqual([false,false,false,false,true]);
    expect(records[0]?.view.hardFailure).toContain("GPS");
    expect(records[1]?.view.hardFailure).toContain("SDK");
    expect(records[2]?.view.sdkUnavailable).toBe(true);
    expect(records[2]?.view.hardFailure).toBeNull();
    expect(records[3]?.hasCorrected).toBe(false);
    expect(calls).toEqual([]);
  } finally { sql.close(); }
});

for (const long of [false,true]) test(`15 records: full vs compact, long evidence=${long}`, async () => {
  const {ctx,insert,sql,calls} = fixture();
  try {
    const row = prepared("warn");
    const report = JSON.parse(row.reportJson);
    // Stress long evidence without changing the check outcomes.
    if (long) report.checks[0].details.push("采样证据 ".repeat(14000));
    for (let id=1;id<=15;id++) insert(id,{...row,reportJson:JSON.stringify(report)});
    const compact = await Actions.listRecords.handler(ctx,{limit:100});
    const records = await Promise.all(compact.records.map(r=>loadRecordOut(ctx,r.id)));
    const before = Buffer.byteLength(JSON.stringify({...compact,records}));
    const json = JSON.stringify(Actions.listRecords.response.parse(compact));
    const after = Buffer.byteLength(json);
    console.log("15 records, UTF-8 JSON bytes:",before,"->",after);
    expect(json).not.toMatch(/"(report|track|perKm|repairLog|checks|repairPlan)":/);
    expect(after).toBeLessThan(50000);
    expect(after).toBeLessThan(before/(long ? 20 : 2));
    expect(calls).toEqual([]);
  } finally { sql.close(); }
});

// Deliberately different file_id, main device and sensor identities. Include
// a non-device source string as well so a residual global cleaner is visible.
function sourceFixture(omitMain = false, spike = false) {
  const ride = new Track();
  ride.ride(720, i => ({ kmh:Math.min(25,i*2,(719-i)*2),hr:spike && i===333 ? 201 : 150 }));
  const input = buildFit(ride.samples, [], [{index:1,type:120,source:1}], 12345,
    false, true, false, omitMain);
  const sport: FieldSpec[] = [[3,20,7,0]];
  const extra = [...definition(4,12,sport),...dataMessage(4,sport)];
  const bytes = new Uint8Array([...input.slice(0,-2),...extra,0,0]);
  const view = new DataView(bytes.buffer);
  view.setUint32(4,bytes.length-14,true);
  const parsed = parseFit(bytes);
  for (const m of parsed.messages) {
    if (![0,23,12].includes(m.globalNum)) continue;
    const field = (n:number) => m.fields.find(f=>f.num===n)!;
    const file = m.globalNum===0;
    const sensor = m.globalNum===23 && field(0).value===1;
    if (m.globalNum!==12) {
      view.setUint16(field(file ? 1 : 2).offset,sensor ? 1 : 32,true);
      view.setUint16(field(file ? 2 : 4).offset,file ? 321 : sensor ? 1001 : 322,true);
    }
    const text = file ? "SIM Rotor" : sensor ? "SIM Sensor" :
      m.globalNum===12 ? "Virtual Ride" : "SIM Head Unit";
    bytes.set(new TextEncoder().encode(text),field(file ? 8 : m.globalNum===12 ? 3 : 27).offset);
  }
  recomputeCrcs(bytes,parsed);
  return bytes;
}

function sourceBytes(bytes:Uint8Array) {
  return parseFit(bytes).messages.filter(m=>[0,23,12].includes(m.globalNum)).map(m=>
    bytes.slice(m.offset,Math.max(...m.fields.map(f=>f.offset+f.size))));
}

test("non-Garmin identifiers, SIM strings and sport survive inspection byte for byte",()=>{
  const raw=sourceFixture();
  const original=raw.slice();
  const {corrected,report}=analyzeFit(raw);
  expect(raw).toEqual(original);
  expect(corrected).toEqual(original);
  expect(report.summary).toMatchObject({manufacturer:32,garminProduct:321,
    deviceNameBefore:"SIM Rotor",deviceNameAfter:"SIM Rotor",sportName:"Virtual Ride"});
  expect(report.simChanges).toEqual([]);
  expect([report.simScanBefore,report.simScanAfter]).toEqual([4,4]);
  const identity=report.checks.find(c=>c.id==="sim")!;
  expect(identity.status).toBe("pass");
  expect(identity.details.join(" ")).toContain("SIM Head Unit");
  expect(identity.details.join(" ")).toContain("SIM Sensor");
  expect(report.checks.find(c=>c.id==="provenance")?.status).toBe("warn");
  expect(report.gpsCheck?.status).toBe("pass");
  expect(runSdkCheck(corrected!,report,false).status).toBe("pass");
});

test("no synthetic creator when only a paired sensor exists",()=>{
  const raw=sourceFixture(true);
  const {corrected,report}=analyzeFit(raw);
  expect(corrected).toEqual(raw);
  expect(parseFit(corrected!).messages.filter(m=>m.globalNum===23)).toHaveLength(1);
  expect(report.checks.find(c=>c.id==="sim")?.details.join(" ")).toContain("未补写");
  expect(report.summary.deviceNameAfter).toBe("SIM Rotor");
  expect(runSdkCheck(corrected!,report,false).status).toBe("pass");
});

test("weather, automatic HR repair and explicit recheck preserve every source message",async()=>{
  const {ctx,read,sql,calls}=fixture();
  const network=spyOn(globalThis,"fetch").mockRejectedValue(new Error("offline"));
  try {
    const raw=sourceFixture(false,true);
    const weather=insertWeatherConditions(raw,[{fitTs:T0+20,reportType:0,temperatureC:15,
      feelsLikeC:null,conditionCode:null,windDirectionDeg:null,windSpeedMs:null,
      precipProbPct:null,humidityPct:null}]).bytes;
    expect(sourceBytes(weather)).toEqual(sourceBytes(raw));
    const {record}=await Actions.uploadFit.handler(ctx,{filename:"source.fit",
      dataBase64:Buffer.from(weather).toString("base64")});
    expect(record.repairLog.flatMap(r=>r.applied.map(a=>a.id))).toContain("hr-spike");
    expect(record.correctedFilename).toBe("source_v2.fit");
    expect(record.status).toBe("pending_confirm");
    expect(record.report.simChanges).toEqual([]);
    expect(record.report.weather?.status).toBe("existing");
    expect(sourceBytes(new Uint8Array(read()[0]!.correctedData!))).toEqual(sourceBytes(raw));
    const result=await Actions.recheckRecord.handler(ctx,{id:record.id});
    expect(result.record.summary.deviceNameAfter).toBe("SIM Rotor");
    expect(result.record.report.gpsCheck?.status).toBe("pass");
    expect(result.record.report.sdkCheck?.status).toBe("pass");
    expect(sourceBytes(new Uint8Array(read()[0]!.correctedData!))).toEqual(sourceBytes(raw));
    expect(calls).toEqual([]);
  } finally { network.mockRestore(); sql.close(); }
});
