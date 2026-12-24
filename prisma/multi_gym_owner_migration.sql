DROP INDEX IF EXISTS "gyms_isDeleted_ownerId_key";

CREATE INDEX IF NOT EXISTS "gyms_ownerId_isDeleted_idx"
ON "gyms"("ownerId", "isDeleted");
