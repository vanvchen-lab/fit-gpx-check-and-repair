CREATE TABLE fit_settings (
  id INTEGER PRIMARY KEY,
  auto_handover INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO fit_settings (id, auto_handover) VALUES (1, 0);
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN upload_retry_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN wechat_notified_at INTEGER;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN wechat_notify_error TEXT;
--> statement-breakpoint
UPDATE fit_records SET scheduled_upload_at = scheduled_upload_at + 300000 WHERE status = 'scheduled' AND scheduled_upload_at IS NOT NULL;
