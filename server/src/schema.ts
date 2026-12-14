import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// File bytes live in BLOB columns (not base64 text): ctx.blobs only hands
// out relative URLs for the browser and offers no server-side byte read,
// but the assistant must fetch the corrected file as base64 through an
// action to upload it to iGPSport. FIT files are small (tens of KB to a
// couple of MB), so BLOB storage is proportionate.
export const fitRecords = sqliteTable("fit_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  originalFilename: text("original_filename").notNull(),
  correctedFilename: text("corrected_filename").notNull(),
  originalData: blob("original_data", { mode: "buffer" }).notNull(),
  correctedData: blob("corrected_data", { mode: "buffer" }),
  fileSize: integer("file_size").notNull(),
  verdict: text("verdict", { enum: ["pass", "warn", "fail"] }).notNull(),
  status: text("status", {
    enum: [
      "pending_confirm",
      "pending_upload",
      "scheduled",
      "uploading",
      "uploaded",
      "upload_failed",
      "cancelled",
    ],
  }).notNull(),
  // Status to return to when a cancelled record is restored.
  statusBeforeCancel: text("status_before_cancel", {
    enum: [
      "pending_confirm",
      "pending_upload",
      "scheduled",
      "uploading",
      "uploaded",
      "upload_failed",
      "cancelled",
    ],
  }),
  // Scheduled upload (user rule 2026-12-12): tapping 「交给小小v」 on a
  // record whose activity end instant is still in the future does not
  // import immediately; the space's minute poller fires it 5 minutes
  // AFTER the end instant (buffer rule, same day) so iGPSport never
  // sees an activity ending in the future. scheduledUploadAt is that
  // trigger instant (end + 5 min, UTC epoch); scheduleLocalEnd /
  // scheduleBeijingEnd render the END instant itself, and the trigger
  // renderings are derived from scheduledUploadAt.
  scheduledUploadAt: integer("scheduled_upload_at", { mode: "timestamp_ms" }),
  scheduleTimezone: text("schedule_timezone"),
  scheduleLocalEnd: text("schedule_local_end"),
  scheduleBeijingEnd: text("schedule_beijing_end"),
  scheduleSource: text("schedule_source"),
  scheduleCronId: text("schedule_cron_id"),
  // creating: agent dispatched to create the cron job, not yet confirmed.
  // created: cron job exists (scheduleCronId set). Null: no schedule.
  scheduleState: text("schedule_state", { enum: ["creating", "created"] }),
  scheduleError: text("schedule_error"),
  // Handover rule (2026-12-12, replaces full-auto): a check-pass record
  // stops in pending_upload （待交付） after upload/repair and nothing is
  // scheduled or imported until the user taps 「交给小小v」 (startUpload),
  // which stamps handedOverAt and runs the end-time branch. Null means
  // not handed over — listPendingUpload must not surface it for import.
  // Holding （先不传） or cancelling clears it (revokes the handover).
  handedOverAt: integer("handed_over_at", { mode: "timestamp_ms" }),
  cancelledAt: integer("cancelled_at", { mode: "timestamp_ms" }),
  held: integer("held", { mode: "boolean" }).notNull().default(false),
  slopeGate: integer("slope_gate", { mode: "boolean" }).notNull().default(false),
  summaryJson: text("summary_json").notNull(),
  reportJson: text("report_json").notNull(),
  detailUrl: text("detail_url"),
  uploadError: text("upload_error"),
  // Previous corrected version, kept so an in-space repair can be undone.
  previousData: blob("previous_data", { mode: "buffer" }),
  previousFilename: text("previous_filename"),
  repairLogJson: text("repair_log_json").notNull().default("[]"),
  version: integer("version").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  uploadedAt: integer("uploaded_at", { mode: "timestamp_ms" }),
  // Agent task dispatched by the in-space upload button, and when it
  // started (for stale-upload detection and re-dispatch).
  uploadTaskId: text("upload_task_id"),
  uploadStartedAt: integer("upload_started_at", { mode: "timestamp_ms" }),
  // Failure handling (user rule 2026-12-12): a failed import is retried
  // automatically once (uploadRetryCount 0 -> 1); a second failure stops
  // in upload_failed and notices are dispatched on BOTH channels —
  // WeChat via the existing bridge and the 「骑行空间」 side chat
  // (user rule 2026-12-12, later same day: no main-chat notice; result
  // notices go to WeChat + that side chat only). The agent writes back
  // per channel via reportWechatNotifyResult.
  // A manual 「交给小小v」 retry resets the count for a fresh cycle.
  uploadRetryCount: integer("upload_retry_count").notNull().default(0),
  wechatNotifiedAt: integer("wechat_notified_at", { mode: "timestamp_ms" }),
  wechatNotifyError: text("wechat_notify_error"),
  failureSideChatNotifiedAt: integer("failure_side_chat_notified_at", {
    mode: "timestamp_ms",
  }),
  failureSideChatNotifyError: text("failure_side_chat_notify_error"),
  // Success notices (user rule 2026-12-12): a successful iGPSport
  // import notifies on BOTH channels — WeChat via the existing bridge
  // and the 「骑行空间」 side chat (NOT the main chat; amended later
  // the same day) — dispatched as one agent task that writes back
  // per channel via reportSuccessNotifyResult. Null + null error =
  // not yet confirmed (dispatch in flight or never sent). The
  // main_chat_* column names are legacy from the brief main-chat
  // version; they now store the side-chat outcome.
  successWechatNotifiedAt: integer("success_wechat_notified_at", {
    mode: "timestamp_ms",
  }),
  successWechatNotifyError: text("success_wechat_notify_error"),
  sideChatNotifiedAt: integer("main_chat_notified_at", {
    mode: "timestamp_ms",
  }),
  sideChatNotifyError: text("main_chat_notify_error"),
});

// Single-row settings (id=1). autoHandover (user rule 2026-12-12,
// default off): off = check-pass records stop in 待交付 until the user
// taps 「交给小小v」; on = check-pass records run the end-time branch
// automatically. Warn/fail records always stop for user review either
// way. Turning it on never retroactively triggers stock records.
export const fitSettings = sqliteTable("fit_settings", {
  id: integer("id").primaryKey(),
  autoHandover: integer("auto_handover", { mode: "boolean" })
    .notNull()
    .default(false),
  // High-confidence auto-repair (user rule 2026-12-12, default ON):
  // on upload, high-confidence repair items are applied automatically
  // and logged; medium items still wait for the user's checkbox, low
  // items are annotate-only. Speed repairs must preserve total
  // distance / timer / average speed via subsequent-segment speed
  // compensation, or they are downgraded to manual confirm. Stock
  // records are never retroactively repaired by flipping this.
  autoRepairHigh: integer("auto_repair_high", { mode: "boolean" })
    .notNull()
    .default(true),
  // Last test-notification round (WeChat + 骑行空间 side chat), written back
  // by the dispatched agent via reportTestNotifyResult.
  lastTestNotifyAt: integer("last_test_notify_at", { mode: "timestamp_ms" }),
  lastTestNotifyResult: text("last_test_notify_result"),
});
