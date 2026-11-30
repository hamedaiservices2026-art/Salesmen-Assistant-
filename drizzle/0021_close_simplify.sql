ALTER TABLE "daily_closes" ADD COLUMN "money_entered" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "focus_items" ADD COLUMN "show_on_close" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "target_lines" ADD COLUMN "sum_of_group" text;--> statement-breakpoint
UPDATE "target_lines" SET "sum_of_group" = 'beverage' WHERE "code" = 'kinza' AND "sum_of_group" IS NULL;--> statement-breakpoint
UPDATE "daily_closes" SET "money_entered" = false WHERE "status" = 'draft';
