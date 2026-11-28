CREATE TABLE IF NOT EXISTS kw_accounts(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('patient','caregiver')),salt TEXT NOT NULL,password_hash TEXT NOT NULL,household_id TEXT,patient_id TEXT,UNIQUE(household_id,patient_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_logins(hash TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES kw_accounts(id),expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kw_attempts(bucket TEXT PRIMARY KEY,window INTEGER NOT NULL,count INTEGER NOT NULL);