CREATE TABLE "category_targets" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"month" integer NOT NULL,
	"group_code" text NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_targets_amount" CHECK ("category_targets"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "target_changes" ALTER COLUMN "line_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "target_changes" ADD COLUMN "group_code" text;--> statement-breakpoint
ALTER TABLE "category_targets" ADD CONSTRAINT "category_targets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_targets" ADD CONSTRAINT "category_targets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "category_targets_user_period_group" ON "category_targets" USING btree ("user_id","year","month","group_code");--> statement-breakpoint
CREATE INDEX "category_targets_company_period" ON "category_targets" USING btree ("company_id","year","month");--> statement-breakpoint
ALTER TABLE "target_changes" ADD CONSTRAINT "target_changes_line_or_group" CHECK (("target_changes"."line_id" IS NULL) <> ("target_changes"."group_code" IS NULL));