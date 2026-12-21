-- CreateEnum
CREATE TYPE "pm_project_status" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateTable
CREATE TABLE "pm_projects" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(2000),
    "status" "pm_project_status" NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" UUID NOT NULL,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pm_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm_tasks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(4000),
    "status" VARCHAR(40) NOT NULL,
    "assignee_user_id" UUID,
    "due_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pm_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pm_projects_organization_id_status_idx" ON "pm_projects"("organization_id", "status");

-- CreateIndex
CREATE INDEX "pm_projects_organization_id_created_at_idx" ON "pm_projects"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "pm_projects_id_organization_id_key" ON "pm_projects"("id", "organization_id");

-- CreateIndex
CREATE INDEX "pm_tasks_organization_id_project_id_status_idx" ON "pm_tasks"("organization_id", "project_id", "status");

-- CreateIndex
CREATE INDEX "pm_tasks_organization_id_assignee_user_id_idx" ON "pm_tasks"("organization_id", "assignee_user_id");

-- AddForeignKey
ALTER TABLE "pm_projects" ADD CONSTRAINT "pm_projects_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm_tasks" ADD CONSTRAINT "pm_tasks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm_tasks" ADD CONSTRAINT "pm_tasks_project_id_organization_id_fkey" FOREIGN KEY ("project_id", "organization_id") REFERENCES "pm_projects"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

