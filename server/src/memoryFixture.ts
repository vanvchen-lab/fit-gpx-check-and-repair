import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { getTableColumns } from "drizzle-orm";
import type { Ctx } from "@hatch/space-sdk";
import { fitRecords, fitSettings } from "./schema";

export function fixture() {
  const sql = new Database(":memory:");
  const columns = Object.values(getTableColumns(fitRecords));
  sql.exec("CREATE TABLE fit_records (" + columns.map(c =>
    c.name + " " + c.getSQLType() + (c.primary ? " PRIMARY KEY" : "")).join(",") + ")");
  sql.exec("CREATE TABLE fit_settings (" + Object.values(getTableColumns(fitSettings)).map(c =>
    c.name + " " + c.getSQLType() + (c.primary ? " PRIMARY KEY" : "")).join(",") + ")");
  // Inject a competing writer after application reads, immediately before SQL execution.
  const hook: {beforeUpdate?:()=>void} = {};
  const db = drizzle(sql,{logger:{logQuery(query) {
    if (/^update /i.test(query) && hook.beforeUpdate) {
      const run = hook.beforeUpdate;
      delete hook.beforeUpdate;
      run();
    }
  }}});
  const calls: string[] = [];
  const messages: string[] = [];
  const agent = { failImport: false };
  const ctx = {
    db: () => db, invalidateQueries() {},
    agent: { async spawnTask(message: string, opts: { expectsAction: string }) {
      calls.push(opts.expectsAction);
      messages.push(message);
      if (agent.failImport && opts.expectsAction === "reportUploadResult")
        return { ok:false,error:"mock dispatch failed" };
      return { ok: true, taskId: "fake" };
    } },
  } as unknown as Ctx;
  function insert(id: number, overrides: Partial<typeof fitRecords.$inferInsert>) {
    db.insert(fitRecords).values({
      id, originalFilename: "sample.fit", correctedFilename: "sample.fit",
      originalData: Buffer.from([0]), fileSize: 1, status: "pending_upload",
      reportJson: JSON.stringify({ summary: {}, repairPlan: [], metrics: {},
        meterSummary: { pauseMeters: 0 }, checks: [], verdict: "pass" }),
      summaryJson: "{}", verdict: "pass", ...overrides,
    }).run();
  }
  return { ctx, insert, sql, calls, messages, agent, hook, read: () => db.select().from(fitRecords).all() };
}
