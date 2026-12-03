ALTER TABLE "daily_closes" ADD COLUMN "collected_cash" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_closes" ADD COLUMN "collected_pos" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_closes" ADD COLUMN "collected_transfer" bigint DEFAULT 0 NOT NULL;