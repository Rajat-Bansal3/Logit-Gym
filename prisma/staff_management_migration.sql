-- Additive staff, permission, and activity-feed schema update.
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'STAFF';

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "members"
  ADD COLUMN IF NOT EXISTS "createdById" TEXT;

ALTER TABLE "sales"
  ADD COLUMN IF NOT EXISTS "createdById" TEXT;

ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "createdById" TEXT;

CREATE TABLE IF NOT EXISTS "staff_profiles" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "fullName" TEXT NOT NULL,
  "designation" TEXT NOT NULL,
  "phone" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "staff_profiles_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "phone" TEXT;
ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "fullName" TEXT;
UPDATE "staff_profiles" AS staff
  SET "fullName" = users."username"
  FROM "users"
  WHERE staff."userId" = users."id" AND staff."fullName" IS NULL;
ALTER TABLE "staff_profiles"
  ALTER COLUMN "fullName" SET NOT NULL;

CREATE TABLE IF NOT EXISTS "staff_permissions" (
  "id" TEXT NOT NULL,
  "staffId" TEXT NOT NULL,
  "feature" TEXT NOT NULL,
  "canRead" BOOLEAN NOT NULL DEFAULT FALSE,
  "canWrite" BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT "staff_permissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "activity_logs" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "actorUserId" TEXT,
  "actorName" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activity_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "staff_profiles_userId_key"
  ON "staff_profiles"("userId");
CREATE INDEX IF NOT EXISTS "staff_profiles_gymId_isActive_idx"
  ON "staff_profiles"("gymId", "isActive");
CREATE UNIQUE INDEX IF NOT EXISTS "staff_permissions_staffId_feature_key"
  ON "staff_permissions"("staffId", "feature");
CREATE INDEX IF NOT EXISTS "staff_permissions_staffId_idx"
  ON "staff_permissions"("staffId");
CREATE INDEX IF NOT EXISTS "activity_logs_gymId_createdAt_idx"
  ON "activity_logs"("gymId", "createdAt");
CREATE INDEX IF NOT EXISTS "activity_logs_actorUserId_idx"
  ON "activity_logs"("actorUserId");
CREATE INDEX IF NOT EXISTS "members_createdById_idx"
  ON "members"("createdById");
CREATE INDEX IF NOT EXISTS "sales_createdById_idx"
  ON "sales"("createdById");
CREATE INDEX IF NOT EXISTS "payments_createdById_idx"
  ON "payments"("createdById");

DO $$ BEGIN
  ALTER TABLE "staff_profiles"
    ADD CONSTRAINT "staff_profiles_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "staff_profiles"
    ADD CONSTRAINT "staff_profiles_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "staff_permissions"
    ADD CONSTRAINT "staff_permissions_staffId_fkey"
    FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "activity_logs"
    ADD CONSTRAINT "activity_logs_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "activity_logs"
    ADD CONSTRAINT "activity_logs_actorUserId_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "members"
    ADD CONSTRAINT "members_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "sales"
    ADD CONSTRAINT "sales_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "payments"
    ADD CONSTRAINT "payments_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
