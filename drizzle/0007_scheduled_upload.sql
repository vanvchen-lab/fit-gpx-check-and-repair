ALTER TABLE fit_records ADD COLUMN scheduled_upload_at INTEGER;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_timezone TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_local_end TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_beijing_end TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_source TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_cron_id TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_state TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN schedule_error TEXT;
