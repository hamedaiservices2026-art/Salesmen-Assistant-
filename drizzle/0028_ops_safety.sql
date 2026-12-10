CREATE TABLE "audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"actor_role" text NOT NULL,
	"action" text NOT NULL,
	"target_user_id" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_log" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text,
	"fingerprint" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"route" text NOT NULL,
	"error_class" text NOT NULL,
	"message" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"alerted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ops_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"last_cron_at" timestamp with time zone,
	"last_cron_ok" boolean,
	"last_cron_result" jsonb,
	"last_alert_at" timestamp with time zone,
	CONSTRAINT "ops_state_single_row" CHECK ("ops_state"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "retention_settings" (
	"company_id" text PRIMARY KEY NOT NULL,
	"draft_days" integer DEFAULT 14 NOT NULL,
	"usage_days" integer DEFAULT 90 NOT NULL,
	"error_days" integer DEFAULT 30 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retention_settings_draft_days" CHECK ("retention_settings"."draft_days" between 1 and 30),
	CONSTRAINT "retention_settings_usage_days" CHECK ("retention_settings"."usage_days" between 7 and 90),
	CONSTRAINT "retention_settings_error_days" CHECK ("retention_settings"."error_days" between 7 and 30)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_sign_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_log" ADD CONSTRAINT "error_log_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_settings" ADD CONSTRAINT "retention_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_settings" ADD CONSTRAINT "retention_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_company_created" ON "audit_log" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "error_log_fingerprint_hour" ON "error_log" USING btree ("fingerprint","hour");--> statement-breakpoint
CREATE INDEX "error_log_last_seen" ON "error_log" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "error_log_company_last_seen" ON "error_log" USING btree ("company_id","last_seen_at");