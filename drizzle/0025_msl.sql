CREATE TABLE "msl_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"period_from" date,
	"period_to" date,
	"file_name" text NOT NULL,
	"uploaded_by" text NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"outlet_count" integer DEFAULT 0 NOT NULL,
	"msl_count" integer DEFAULT 0 NOT NULL,
	"compliant_count" integer DEFAULT 0 NOT NULL,
	"file_tdp_h" integer,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "msl_outlet_skus" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"batch_id" text NOT NULL,
	"route" text,
	"outlet_id" text NOT NULL,
	"outlet_name" text,
	"outlet_name_ar" text,
	"segment" text,
	"channel" text,
	"sku_code" text NOT NULL,
	"description" text,
	"category" text,
	"category_source" text,
	"msl" boolean NOT NULL,
	"compliant" boolean,
	"volume" double precision
);
--> statement-breakpoint
CREATE TABLE "msl_settings" (
	"company_id" text PRIMARY KEY NOT NULL,
	"required_bp" integer DEFAULT 9500 NOT NULL,
	"csd_bp" integer,
	"water_bp" integer,
	"lrb_bp" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "msl_settings_required_range" CHECK ("msl_settings"."required_bp" between 0 and 10000),
	CONSTRAINT "msl_settings_category_range" CHECK (coalesce("msl_settings"."csd_bp", 0) between 0 and 10000 and coalesce("msl_settings"."water_bp", 0) between 0 and 10000 and coalesce("msl_settings"."lrb_bp", 0) between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "msl_sku_categories" (
	"company_id" text NOT NULL,
	"sku_code" text NOT NULL,
	"category" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "msl_sku_categories_company_id_sku_code_pk" PRIMARY KEY("company_id","sku_code")
);
--> statement-breakpoint
CREATE TABLE "msl_visits" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"user_id" text NOT NULL,
	"visit_date" date NOT NULL,
	"customer_code" text,
	"customer_name" text,
	"source" text NOT NULL,
	"target_total" integer,
	"actual_total" integer,
	"required_bp" integer NOT NULL,
	"needed" integer DEFAULT 0 NOT NULL,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recommended" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sold" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sold_msl" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "msl_batches" ADD CONSTRAINT "msl_batches_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_batches" ADD CONSTRAINT "msl_batches_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_outlet_skus" ADD CONSTRAINT "msl_outlet_skus_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_outlet_skus" ADD CONSTRAINT "msl_outlet_skus_batch_id_msl_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."msl_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_settings" ADD CONSTRAINT "msl_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_sku_categories" ADD CONSTRAINT "msl_sku_categories_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_visits" ADD CONSTRAINT "msl_visits_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl_visits" ADD CONSTRAINT "msl_visits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "msl_batches_company_created" ON "msl_batches" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "msl_batches_one_active" ON "msl_batches" USING btree ("company_id") WHERE "msl_batches"."active";--> statement-breakpoint
CREATE UNIQUE INDEX "msl_outlet_skus_batch_outlet_sku" ON "msl_outlet_skus" USING btree ("batch_id","outlet_id","sku_code");--> statement-breakpoint
CREATE INDEX "msl_outlet_skus_company_batch_sku" ON "msl_outlet_skus" USING btree ("company_id","batch_id","sku_code");--> statement-breakpoint
CREATE INDEX "msl_visits_company_date" ON "msl_visits" USING btree ("company_id","visit_date");--> statement-breakpoint
CREATE INDEX "msl_visits_company_user_date" ON "msl_visits" USING btree ("company_id","user_id","visit_date");