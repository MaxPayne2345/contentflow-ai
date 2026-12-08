CREATE TYPE "public"."material_processing_status" AS ENUM('queued', 'running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "material_analysis_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"schema_version" varchar(32) NOT NULL,
	"result_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_analysis_results_schema_version_not_empty" CHECK (char_length(btrim("material_analysis_results"."schema_version")) > 0),
	CONSTRAINT "material_analysis_results_json_object" CHECK (jsonb_typeof("material_analysis_results"."result_json") = 'object')
);
--> statement-breakpoint
CREATE TABLE "material_processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"material_id" uuid NOT NULL,
	"status" "material_processing_status" DEFAULT 'queued' NOT NULL,
	"content_sha256" varchar(64) NOT NULL,
	"pipeline_version" varchar(32) NOT NULL,
	"normalizer_version" varchar(32) NOT NULL,
	"chunker_version" varchar(32) NOT NULL,
	"provider_key" varchar(64) NOT NULL,
	"model_id" varchar(128),
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"retry_of_job_id" uuid,
	"error_code" varchar(64),
	"error_message" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"lease_token" uuid,
	CONSTRAINT "material_processing_jobs_attempts_nonnegative" CHECK ("material_processing_jobs"."attempts" >= 0),
	CONSTRAINT "material_processing_jobs_max_attempts_range" CHECK ("material_processing_jobs"."max_attempts" between 1 and 10),
	CONSTRAINT "material_processing_jobs_attempts_within_limit" CHECK ("material_processing_jobs"."attempts" <= "material_processing_jobs"."max_attempts"),
	CONSTRAINT "material_processing_jobs_content_sha256_format" CHECK ("material_processing_jobs"."content_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "material_processing_jobs_versions_not_empty" CHECK (char_length(btrim("material_processing_jobs"."pipeline_version")) > 0
        and char_length(btrim("material_processing_jobs"."normalizer_version")) > 0
        and char_length(btrim("material_processing_jobs"."chunker_version")) > 0),
	CONSTRAINT "material_processing_jobs_provider_key_not_empty" CHECK (char_length(btrim("material_processing_jobs"."provider_key")) > 0)
);
--> statement-breakpoint
ALTER TABLE "material_analysis_results" ADD CONSTRAINT "material_analysis_results_job_id_material_processing_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."material_processing_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_processing_jobs" ADD CONSTRAINT "material_processing_jobs_material_id_source_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."source_materials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_processing_jobs" ADD CONSTRAINT "material_processing_jobs_retry_of_job_id_material_processing_jobs_id_fk" FOREIGN KEY ("retry_of_job_id") REFERENCES "public"."material_processing_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "material_analysis_results_job_id_unique" ON "material_analysis_results" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "idx_material_processing_jobs_material_created" ON "material_processing_jobs" USING btree ("material_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_material_processing_jobs_queue_status_created" ON "material_processing_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_material_processing_jobs_expired_lease" ON "material_processing_jobs" USING btree ("locked_until") WHERE "material_processing_jobs"."status" = 'running' and "material_processing_jobs"."locked_until" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "material_processing_jobs_active_per_material_unique" ON "material_processing_jobs" USING btree ("material_id") WHERE "material_processing_jobs"."status" in ('queued', 'running');
--> statement-breakpoint
CREATE FUNCTION public.ensure_material_analysis_result_job_succeeded()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM public.material_processing_jobs
		WHERE id = NEW.job_id
			AND status = 'succeeded'
	) THEN
		RAISE EXCEPTION 'analysis result requires a succeeded processing job'
			USING ERRCODE = '23514',
				CONSTRAINT = 'material_analysis_results_requires_succeeded_job';
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER material_analysis_results_requires_succeeded_job
BEFORE INSERT OR UPDATE ON public.material_analysis_results
FOR EACH ROW
EXECUTE FUNCTION public.ensure_material_analysis_result_job_succeeded();