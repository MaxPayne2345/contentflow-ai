CREATE TYPE "public"."source_material_status" AS ENUM('uploaded', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."source_material_type" AS ENUM('text', 'txt', 'docx', 'pdf');--> statement-breakpoint
CREATE TABLE "source_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"title" varchar(200) NOT NULL,
	"source_type" "source_material_type" NOT NULL,
	"original_filename" varchar(255),
	"storage_key" varchar(36),
	"extracted_text" text,
	"file_size_bytes" integer NOT NULL,
	"mime_type" varchar(127) NOT NULL,
	"status" "source_material_status" DEFAULT 'uploaded' NOT NULL,
	"error_message" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_materials_file_size_bytes_range" CHECK ("source_materials"."file_size_bytes" between 0 and 20971520),
	CONSTRAINT "source_materials_title_length" CHECK (char_length(btrim("source_materials"."title")) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "source_materials" ADD CONSTRAINT "source_materials_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_source_materials_project_created" ON "source_materials" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "source_materials_storage_key_unique" ON "source_materials" USING btree ("storage_key") WHERE "source_materials"."storage_key" is not null;