CREATE TABLE IF NOT EXISTS "workout_templates" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "catalogVersion" TEXT NOT NULL DEFAULT 'v2.0.2',
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "workout_templates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "workout_template_items" (
  "id" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "exerciseId" TEXT NOT NULL,
  "exerciseName" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "sets" INTEGER NOT NULL,
  "repsMin" INTEGER NOT NULL,
  "repsMax" INTEGER,
  "restSeconds" INTEGER,
  "notes" TEXT,
  CONSTRAINT "workout_template_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "member_workouts" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "memberId" TEXT NOT NULL,
  "sourceTemplateId" TEXT,
  "createdByUserId" TEXT,
  "assignedByUserId" TEXT,
  "origin" TEXT NOT NULL DEFAULT 'PERSONAL',
  "name" TEXT NOT NULL,
  "description" TEXT,
  "catalogVersion" TEXT NOT NULL DEFAULT 'v2.0.2',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "member_workouts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "member_workout_items" (
  "id" TEXT NOT NULL,
  "workoutId" TEXT NOT NULL,
  "exerciseId" TEXT NOT NULL,
  "exerciseName" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "sets" INTEGER NOT NULL,
  "repsMin" INTEGER NOT NULL,
  "repsMax" INTEGER,
  "restSeconds" INTEGER,
  "notes" TEXT,
  CONSTRAINT "member_workout_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "workout_template_items_templateId_position_key"
  ON "workout_template_items"("templateId", "position");
CREATE INDEX IF NOT EXISTS "workout_templates_gymId_isActive_updatedAt_idx"
  ON "workout_templates"("gymId", "isActive", "updatedAt");
CREATE INDEX IF NOT EXISTS "workout_templates_createdByUserId_idx"
  ON "workout_templates"("createdByUserId");
CREATE INDEX IF NOT EXISTS "workout_template_items_templateId_idx"
  ON "workout_template_items"("templateId");
CREATE INDEX IF NOT EXISTS "member_workouts_gymId_memberId_createdAt_idx"
  ON "member_workouts"("gymId", "memberId", "createdAt");
CREATE INDEX IF NOT EXISTS "member_workouts_sourceTemplateId_idx"
  ON "member_workouts"("sourceTemplateId");
CREATE INDEX IF NOT EXISTS "member_workouts_assignedByUserId_idx"
  ON "member_workouts"("assignedByUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "member_workout_items_workoutId_position_key"
  ON "member_workout_items"("workoutId", "position");
CREATE INDEX IF NOT EXISTS "member_workout_items_workoutId_idx"
  ON "member_workout_items"("workoutId");

DO $$ BEGIN
  ALTER TABLE "workout_templates" ADD CONSTRAINT "workout_templates_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "workout_templates" ADD CONSTRAINT "workout_templates_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "workout_template_items" ADD CONSTRAINT "workout_template_items_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "workout_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workouts" ADD CONSTRAINT "member_workouts_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workouts" ADD CONSTRAINT "member_workouts_memberId_fkey"
    FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workouts" ADD CONSTRAINT "member_workouts_sourceTemplateId_fkey"
    FOREIGN KEY ("sourceTemplateId") REFERENCES "workout_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workouts" ADD CONSTRAINT "member_workouts_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workouts" ADD CONSTRAINT "member_workouts_assignedByUserId_fkey"
    FOREIGN KEY ("assignedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_items" ADD CONSTRAINT "member_workout_items_workoutId_fkey"
    FOREIGN KEY ("workoutId") REFERENCES "member_workouts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

INSERT INTO "staff_permissions" ("id", "staffId", "feature", "canRead", "canWrite")
SELECT 'workouts-' || "id", "id", 'workouts', FALSE, FALSE
FROM "staff_profiles"
ON CONFLICT ("staffId", "feature") DO NOTHING;
