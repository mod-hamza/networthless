CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payee_name_trgm_idx" ON "payee" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transaction_raw_payee_trgm_idx" ON "transaction" USING gin ("raw_payee" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transaction_notes_trgm_idx" ON "transaction" USING gin ("notes" gin_trgm_ops);
