ALTER TABLE fit_records ADD COLUMN status_before_cancel TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN cancelled_at INTEGER;
