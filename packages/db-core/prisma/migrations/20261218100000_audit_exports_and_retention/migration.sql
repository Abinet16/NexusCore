-- P7-1: audit export requests + audit retention purge.

CREATE TYPE "audit_export_status" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

CREATE TABLE "audit_exports" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "status" "audit_export_status" NOT NULL DEFAULT 'PENDING',
    "filters" JSONB NOT NULL,
    "file_path" TEXT,
    "row_count" INTEGER,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "audit_exports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "audit_exports_organization_id_created_at_idx" ON "audit_exports"("organization_id", "created_at" DESC);
CREATE INDEX "audit_exports_status_created_at_idx" ON "audit_exports"("status", "created_at");

ALTER TABLE "audit_exports" ADD CONSTRAINT "audit_exports_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- audit_logs stays append-only; the retention purge may delete rows older than 365 days, and only inside a
-- transaction that sets `nexuscore.audit_purge = 'on'` (set_config(..., true)).
CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('nexuscore.audit_purge', true) = 'on'
     AND OLD.created_at < now() - interval '365 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only';
END $$;
