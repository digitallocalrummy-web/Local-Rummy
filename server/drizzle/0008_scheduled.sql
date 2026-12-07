ALTER TYPE "public"."code_table_status" ADD VALUE 'scheduled';--> statement-breakpoint
ALTER TABLE "code_tables" ADD COLUMN "starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "code_tables" ADD COLUMN "reminded_at" timestamp with time zone;