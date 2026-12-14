ALTER TABLE fit_records ADD COLUMN previous_data BLOB;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN previous_filename TEXT;
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN repair_log_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE fit_records ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
