import { test, expect } from "bun:test";
import { Actions, runUploadBranch } from "./actions";
import { fixture } from "./memoryFixture";

test("batch skips protected rows before parsing or writing and isolates broken reports", async () => {
  const { ctx, insert, sql, calls, read } = fixture();
  const broken = { correctedData: Buffer.from([0]), reportJson: "{" };
  insert(1, { ...broken, status: "scheduled", scheduledUploadAt: new Date(), handedOverAt: new Date() });
  insert(2, broken);
  insert(3, { ...broken, held: true });
  insert(4, { ...broken, status: "uploaded" });
  const before = read();
  const changes = sql.query("select total_changes()").get();
  const result = await Actions.batchStartUpload.handler(ctx, { ids: [1,2,3,4] });
  expect(result.results.map(r => r.id)).toEqual([1,2,3,4]);
  expect(result.results[0]?.message).toContain("scheduled");
  expect(result.results[2]?.message).toContain("暂缓");
  expect(result.results[3]?.message).toContain("uploaded");
  expect(read()).toEqual(before);
  expect(sql.query("select total_changes()").get()).toEqual(changes);
  expect(calls).toEqual([]);
  sql.close();
});

test("two concurrent successful callbacks claim one completion and one notice task", async () => {
  const { ctx, insert, calls, read, sql } = fixture();
  insert(1, { status: "uploading", uploadStartedAt: new Date() });
  const submit = (detailUrl: string) => Actions.reportUploadResult.handler(ctx,
    { id: 1, success: true, detailUrl });
  await Promise.all([submit("first"), submit("second")]);
  expect(calls).toEqual(["reportSuccessNotifyResult"]);
  const saved = read()[0];
  expect(saved?.detailUrl).toBe("first");
  expect(saved?.uploadedAt).toBeInstanceOf(Date);
  await submit("late");
  expect(read()[0]).toEqual(saved);
  expect(calls).toHaveLength(1);
  sql.close();
});

test("final batch and automatic reads reject a new warning or hold before manual gates", async () => {
  const { ctx, insert, read, calls, sql } = fixture();
  insert(1, { verdict: "warn", correctedData: Buffer.from([0]) });
  insert(2, { held: true, correctedData: Buffer.from([0]) });
  const before = read();
  for (const source of ["batch", "automatic"] as const) {
    await expect(runUploadBranch(ctx, 1, source)).rejects.toThrow("警告");
    await expect(runUploadBranch(ctx, 2, source)).rejects.toThrow("暂缓");
  }
  expect(read()).toEqual(before);
  expect(calls).toEqual([]);
  sql.close();
});

test("reading due queue repeatedly never parses history, dispatches or updates notifications", async () => {
  const {ctx,insert,sql,calls,read} = fixture();
  insert(1,{status:"scheduled",scheduledUploadAt:new Date(1),handedOverAt:new Date(0),reportJson:"{"});
  insert(2,{status:"uploaded",successWechatNotifyError:"failed",reportJson:"{"});
  const before = read();
  const changes = sql.query("select total_changes()").get();
  for (let i=0;i<2;i++) {
    const snapshot = await Actions.getQueueSnapshot.handler(ctx,{});
    expect(snapshot.records.map(r => r.status)).toEqual(["uploaded","scheduled"]);
    expect(Object.keys(snapshot.records[0]!).sort()).toEqual(
      ["id","scheduleState","scheduledUploadAt","status","updatedAt"]);
  }
  expect(read()).toEqual(before);
  expect(sql.query("select total_changes()").get()).toEqual(changes);
  expect(calls).toEqual([]);
  sql.close();
});

test("opening a historical report without corrected bytes is read only", async () => {
  const {ctx,insert,sql,calls,read} = fixture();
  insert(1,{status:"scheduled",scheduledUploadAt:new Date(50000),handedOverAt:new Date(1)});
  const before = read();
  const changes = sql.query("select total_changes()").get();
  const view = await Actions.getRecordDetail.handler(ctx,{id:1});
  expect(view.record.status).toBe("scheduled");
  expect(read()).toEqual(before);
  expect(sql.query("select total_changes()").get()).toEqual(changes);
  expect(calls).toEqual([]);
  sql.close();
});

test("failed notification callback preserves successful import and schedules nothing", async () => {
  const {ctx,insert,sql,calls,read} = fixture();
  insert(1,{status:"uploaded",uploadedAt:new Date(123),detailUrl:"original"});
  await Actions.reportSuccessNotifyResult.handler(ctx,{
    id:1,wechatSuccess:false,sideChatSuccess:true,wechatError:"timeout",
  });
  const saved = read()[0]!;
  expect(saved.status).toBe("uploaded");
  expect(saved.detailUrl).toBe("original");
  expect(saved.uploadedAt?.getTime()).toBe(123);
  expect(saved.successWechatNotifyError).toContain("timeout");
  expect(saved.sideChatNotifiedAt).toBeInstanceOf(Date);
  expect(calls).toEqual([]);
  sql.close();
});

import { weatherVerified } from "./weather";
import { displaySamples } from "./trackPresentation";

test("weather cannot be verified by an unavailable SDK even with zero reported errors",()=>{
  const before={decodeErrorCount:0};
  expect(weatherVerified(before,{status:"unavailable",decodeErrorCount:0})).toBe(false);
  expect(weatherVerified(before,{status:"fail",decodeErrorCount:0})).toBe(false);
  expect(weatherVerified(before,{status:"warn",decodeErrorCount:1})).toBe(false);
  expect(weatherVerified(before,{status:"pass",decodeErrorCount:0})).toBe(true);
});

test("pathological GPS loss has a hard cap and never connects across missing spans",()=>{
  const points=Array.from({length:9501},(_,t)=>({t,distance:t,grade:0,speed:2,hr:140,power:110,altitude:1,cadence:80}));
  const {segments,keep,capped}=displaySamples(points,points.map(p=>p.t%2===0),[],[],1500);
  expect(capped).toBe(true);
  expect(keep.size).toBe(3000);
  expect(keep.has(0) && keep.has(9500)).toBe(true);
  const ids=[...keep].map(i=>segments[i]).filter(n=>n!=null);
  expect(new Set(ids).size).toBe(ids.length);
});

test("snapshot honestly reports a truncated 100-record window",async()=>{
  const {ctx,insert,sql}=fixture();
  for(let i=1;i<=100;i++) insert(i,{});
  expect((await Actions.getQueueSnapshot.handler(ctx,{})).truncated).toBe(false);
  insert(101,{});
  const snapshot=await Actions.getQueueSnapshot.handler(ctx,{});
  expect(snapshot.truncated).toBe(true);
  expect(snapshot.records.length).toBe(100);
  expect(snapshot.records[99]?.id).toBe(2);
  sql.close();
});
