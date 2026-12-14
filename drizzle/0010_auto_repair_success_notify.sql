ALTER TABLE fit_settings ADD COLUMN auto_repair_high INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE fit_settings ADD COLUMN last_test_notify_at INTEGER;
--> statement-breakpoint
ALTER TABLE fit_settings ADD COLUMN last_test_notify_result TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN success_wechat_notified_at INTEGER;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN success_wechat_notify_error TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN main_chat_notified_at INTEGER;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN main_chat_notify_error TEXT;
