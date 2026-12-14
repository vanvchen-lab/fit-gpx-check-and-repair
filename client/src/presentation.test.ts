import { test, expect } from "bun:test";
import { connected, fieldChanged, kmWindow, problemNeighbours, meterRuns, percentage, activityOrder } from "./presentation";
import { issueGroups, missingCoverage } from "./reportSummary";
import { dueText, noticeStatus, queueChanged, queueDelay } from "./queueState";

test("map never connects separate segments and repair markers follow one metric", () => {
  expect(connected(1,2)).toBe(false);
  expect(connected(null,null)).toBe(false);
  expect(connected(2,2)).toBe(true);
  expect(fieldChanged(["speed"],"speedKmh")).toBe(true);
  expect(fieldChanged(["power"],"hr")).toBe(false);
});

test("grouping retains every check and plan including unknown history", () => {
  const checks = [{id:"slope"},{id:"old"}];
  const plans = [{id:"grade-spike"},{id:"no-grade"},{id:"unknown"}];
  const groups = issueGroups(checks,plans);
  expect(groups.flatMap(g=>g.check ? [g.check] : [])).toEqual(checks);
  expect(groups.flatMap(g=>g.plans)).toEqual(plans);
  expect(groups[0]?.plans.length).toBe(2);
  checks.forEach(c=>Object.freeze(c));
  Object.freeze(checks);
  expect(missingCoverage(checks)).toHaveLength(4);
});

test("local window and problem navigation reach the last kilometre", () => {
  const rows = Array.from({length:501},(_,km)=>({km,problemMeters:[0,500].includes(km)?1:0}));
  expect(kmWindow(rows,500)).toEqual(rows.slice(-10));
  expect(problemNeighbours(rows,232).map(r=>r?.km)).toEqual([0,500]);
  expect(problemNeighbours(rows,500)[1]).toBeUndefined();
});

test("runs split at gaps and restore all meter evidence", () => {
  const rows = [1,2,4,5,6].map(meter=>({meter,problems:[meter<5?"A":"B"]}));
  expect(meterRuns(rows).map(r=>r.length)).toEqual([2,1,2]);
  expect(meterRuns(rows).flat()).toEqual(rows);
});

test("trend uses full meter total and keeps missing distinct from zero", () => {
  expect(percentage(50,2000)).toBe(2.5);
  expect(percentage(0,2000)).toBe(0);
  expect(percentage(null,2000)).toBeNull();
  expect(percentage(0,0)).toBeNull();
  expect([null,"2026","2024"].sort(activityOrder)).toEqual(["2024","2026",null]);
});

test("queue signals a new revision without patching newer local evidence", () => {
  const row = Object.freeze({id:1,status:"uploaded",updatedAt:"2026-01-02"});
  expect(queueChanged([row],[{...row,status:"scheduled",updatedAt:"2026-01-01"}])).toBe(false);
  expect(queueChanged([row],[{...row,updatedAt:"2026-01-03"}])).toBe(true);
  expect(noticeStatus(null,"timeout")).toContain("失败");
  expect(noticeStatus(null,null)).toBe("暂无回写");
  expect(row.status).toBe("uploaded");
});

test("server time only changes the due label and read cadence", () => {
  const trigger = new Date(200000).toISOString();
  expect(dueText(trigger,199999)).toBe("");
  expect(dueText(trigger,200000)).toContain("等待");
  expect(dueText(trigger,320000)).toContain("逾期");
  const records = [{id:1,status:"scheduled",updatedAt:trigger,scheduledUploadAt:trigger,scheduleState:"created"}];
  expect(queueDelay({serverNow:0,records})).toBe(60000);
  expect(queueDelay({serverNow:200000,records})).toBe(10000);
  expect(queueDelay({serverNow:200000,records:[{...records[0]!,status:"uploading"}]})).toBe(5000);
});

import { meterTrend } from "./presentation";
import { noticeCounts, snapshotTime } from "./queueState";

test("one summary supplies numerator and denominator even when legacy metrics disagree",()=>{
  expect(meterTrend({totalMeters:2000,perKm:[{problemMeters:0},{problemMeters:100}]}))
    .toEqual({problemMeters:100,pct:5});
  expect(meterTrend(null)).toEqual({problemMeters:null,pct:null});
  expect(meterTrend({totalMeters:2000,perKm:[]}).pct).toBeNull();
});
test("clock advances from server, never backwards or from a stale snapshot",()=>{
  expect(snapshotTime(12000,3000,5000)).toBe(14000);
  expect(snapshotTime(12000,3000,1000)).toBe(12000);
  expect(snapshotTime(12000,3000,94000)).toBeUndefined();
});
test("only terminal results count per channel, historic and conflicting evidence stays unknown",()=>{
  const r={status:"uploaded",successWechatNotifiedAt:"t",successWechatNotifyError:null,
    sideChatNotifiedAt:null,sideChatNotifyError:"旧主聊天",wechatNotifiedAt:null,wechatNotifyError:null,
    failureSideChatNotifiedAt:null,failureSideChatNotifyError:null};
  const rows=[r,{...r,status:"upload_failed",wechatNotifyError:"error",failureSideChatNotifiedAt:"t"},
    {...r,status:"scheduled"},{...r,successWechatNotifyError:"conflict",sideChatNotifyError:"error"}];
  expect(noticeCounts(rows,false)).toEqual({sent:1,failed:1,unknown:1});
  expect(noticeCounts(rows,true)).toEqual({sent:1,failed:1,unknown:1});
});
