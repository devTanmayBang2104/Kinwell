CREATE TABLE IF NOT EXISTS care(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,body TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_invitations(hash TEXT PRIMARY KEY, household_id TEXT NOT NULL, patient_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_devices(hash TEXT PRIMARY KEY, household_id TEXT NOT NULL, patient_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_push_keys(id INTEGER PRIMARY KEY,pub TEXT NOT NULL,jwk TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_push_devices(endpoint TEXT PRIMARY KEY,household_id TEXT NOT NULL,patient_id TEXT NOT NULL,subject TEXT NOT NULL,created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_push_receipts(id TEXT PRIMARY KEY,created_at INTEGER NOT NULL);
