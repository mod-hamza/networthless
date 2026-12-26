DROP INDEX "fx_rate_date_pair_uq";--> statement-breakpoint
ALTER TABLE "fx_rate" ADD COLUMN "household_id" uuid;--> statement-breakpoint
ALTER TABLE "fx_rate" ADD CONSTRAINT "fx_rate_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fx_rate_household_date_pair_uq" ON "fx_rate" USING btree ("household_id","date","from_currency","to_currency") WHERE "fx_rate"."household_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "fx_rate_date_pair_uq" ON "fx_rate" USING btree ("date","from_currency","to_currency") WHERE "fx_rate"."household_id" is null;