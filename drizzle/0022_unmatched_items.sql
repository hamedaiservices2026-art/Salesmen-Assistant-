CREATE TABLE "ai_unmatched_items" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"line_code" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_unmatched_items" ADD CONSTRAINT "ai_unmatched_items_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_unmatched_items_company_key" ON "ai_unmatched_items" USING btree ("company_id","name_key");--> statement-breakpoint
CREATE INDEX "ai_unmatched_items_company_status" ON "ai_unmatched_items" USING btree ("company_id","status","last_seen_at");