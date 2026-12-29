CREATE TABLE IF NOT EXISTS "member_workout_schedules" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "memberId" TEXT NOT NULL,
  "workoutId" TEXT NOT NULL,
  "dayOfWeek" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "member_workout_schedules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "member_workout_schedules_dayOfWeek_check" CHECK ("dayOfWeek" BETWEEN 1 AND 7)
);

CREATE TABLE IF NOT EXISTS "member_workout_sessions" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "memberId" TEXT NOT NULL,
  "workoutId" TEXT,
  "clientRequestId" TEXT NOT NULL,
  "workoutName" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "sessionDate" TEXT NOT NULL,
  "timeZone" TEXT NOT NULL,
  "durationMinutes" INTEGER,
  "bodyWeightKg" DOUBLE PRECISION,
  "calorieMet" DOUBLE PRECISION,
  "estimatedCaloriesKcal" INTEGER,
  "calorieReference" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "member_workout_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "member_workout_sessions_sessionDate_check" CHECK ("sessionDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  CONSTRAINT "member_workout_sessions_durationMinutes_check" CHECK ("durationMinutes" IS NULL OR "durationMinutes" BETWEEN 1 AND 600),
  CONSTRAINT "member_workout_sessions_bodyWeightKg_check" CHECK ("bodyWeightKg" IS NULL OR "bodyWeightKg" BETWEEN 20 AND 500)
);

CREATE TABLE IF NOT EXISTS "member_workout_session_items" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "exerciseId" TEXT NOT NULL,
  "exerciseName" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "completed" BOOLEAN NOT NULL DEFAULT FALSE,
  "plannedSets" INTEGER NOT NULL,
  "setsDone" INTEGER NOT NULL DEFAULT 0,
  "repsPerSet" INTEGER,
  "loadKg" DOUBLE PRECISION,
  CONSTRAINT "member_workout_session_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "member_workout_session_items_plannedSets_check" CHECK ("plannedSets" BETWEEN 1 AND 20),
  CONSTRAINT "member_workout_session_items_setsDone_check" CHECK ("setsDone" BETWEEN 0 AND 20),
  CONSTRAINT "member_workout_session_items_repsPerSet_check" CHECK ("repsPerSet" IS NULL OR "repsPerSet" BETWEEN 1 AND 100),
  CONSTRAINT "member_workout_session_items_loadKg_check" CHECK ("loadKg" IS NULL OR "loadKg" BETWEEN 0 AND 1000)
);

CREATE UNIQUE INDEX IF NOT EXISTS "member_workout_schedules_memberId_dayOfWeek_key"
  ON "member_workout_schedules"("memberId", "dayOfWeek");
CREATE INDEX IF NOT EXISTS "member_workout_schedules_gymId_memberId_idx"
  ON "member_workout_schedules"("gymId", "memberId");
CREATE UNIQUE INDEX IF NOT EXISTS "member_workout_sessions_memberId_clientRequestId_key"
  ON "member_workout_sessions"("memberId", "clientRequestId");
CREATE INDEX IF NOT EXISTS "member_workout_sessions_gymId_origin_sessionDate_idx"
  ON "member_workout_sessions"("gymId", "origin", "sessionDate");
CREATE INDEX IF NOT EXISTS "member_workout_sessions_memberId_sessionDate_idx"
  ON "member_workout_sessions"("memberId", "sessionDate");
CREATE UNIQUE INDEX IF NOT EXISTS "member_workout_session_items_sessionId_position_key"
  ON "member_workout_session_items"("sessionId", "position");
CREATE INDEX IF NOT EXISTS "member_workout_session_items_sessionId_idx"
  ON "member_workout_session_items"("sessionId");

DO $$ BEGIN
  ALTER TABLE "member_workout_schedules" ADD CONSTRAINT "member_workout_schedules_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_schedules" ADD CONSTRAINT "member_workout_schedules_memberId_fkey"
    FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_schedules" ADD CONSTRAINT "member_workout_schedules_workoutId_fkey"
    FOREIGN KEY ("workoutId") REFERENCES "member_workouts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_sessions" ADD CONSTRAINT "member_workout_sessions_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_sessions" ADD CONSTRAINT "member_workout_sessions_memberId_fkey"
    FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_sessions" ADD CONSTRAINT "member_workout_sessions_workoutId_fkey"
    FOREIGN KEY ("workoutId") REFERENCES "member_workouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "member_workout_session_items" ADD CONSTRAINT "member_workout_session_items_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "member_workout_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
