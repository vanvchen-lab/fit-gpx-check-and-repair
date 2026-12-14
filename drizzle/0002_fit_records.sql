DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE fit_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_filename TEXT NOT NULL,
  corrected_filename TEXT NOT NULL,
  original_blob_key TEXT NOT NULL,
  corrected_blob_key TEXT,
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
