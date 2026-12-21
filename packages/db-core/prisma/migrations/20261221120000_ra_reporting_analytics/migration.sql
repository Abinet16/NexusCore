-- CreateTable
CREATE TABLE "ra_saved_reports" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "range_days" INTEGER NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ra_saved_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ra_saved_reports_organization_id_created_at_idx" ON "ra_saved_reports"("organization_id", "created_at");

-- AddForeignKey
ALTER TABLE "ra_saved_reports" ADD CONSTRAINT "ra_saved_reports_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
