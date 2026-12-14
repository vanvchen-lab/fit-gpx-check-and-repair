CREATE TABLE fit_records_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_filename TEXT NOT NULL,
  corrected_filename TEXT NOT NULL,
  original_data BLOB NOT NULL,
  corrected_data BLOB,
  file_size INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  status TEXT NOT NULL,
  held INTEGER NOT NULL DEFAULT 0,
  slope_gate INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL,
  report_json TEXT NOT NULL,
  detail_url TEXT,
  upload_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  uploaded_at INTEGER
);
--> statement-breakpoint
DROP TABLE fit_records;
--> statement-breakpoint
ALTER TABLE fit_records_new RENAME TO fit_records;
