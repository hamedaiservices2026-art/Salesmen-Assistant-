ALTER TABLE "target_lines" ADD COLUMN "group_code" text;--> statement-breakpoint
ALTER TABLE "target_lines" ADD COLUMN "size_ml" integer;--> statement-breakpoint
ALTER TABLE "target_lines" ADD COLUMN "packs_per_case" integer;--> statement-breakpoint
UPDATE "target_lines" SET "group_code" = 'beverage', "size_ml" = 185 WHERE "code" = 'can185' AND "group_code" IS NULL AND "size_ml" IS NULL;--> statement-breakpoint
UPDATE "target_lines" SET "group_code" = 'beverage', "size_ml" = 250, "packs_per_case" = 5 WHERE "code" = 'can250' AND "group_code" IS NULL AND "size_ml" IS NULL;--> statement-breakpoint
UPDATE "target_lines" SET "group_code" = 'beverage', "size_ml" = 320 WHERE "code" = 'can320' AND "group_code" IS NULL AND "size_ml" IS NULL;--> statement-breakpoint
UPDATE "target_lines" SET "group_code" = 'food' WHERE "code" = 'food' AND "group_code" IS NULL;
