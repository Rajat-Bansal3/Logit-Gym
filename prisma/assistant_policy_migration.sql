CREATE TABLE IF NOT EXISTS "assistant_policy_configs" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "version" INTEGER NOT NULL DEFAULT 1,
  "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "minimumConfidence" DOUBLE PRECISION NOT NULL DEFAULT 0.7,
  "enabledIntents" TEXT[] NOT NULL DEFAULT ARRAY[
    'MEMBER_SEARCH',
    'EXPIRING_MEMBERS',
    'EXPIRED_MEMBERS',
    'DELETED_MEMBERS',
    'ATTENDANCE_SUMMARY',
    'FINANCE_SUMMARY',
    'GYM_PROFILE',
    'STAFF_LIST',
    'STAFF_ACTIVITY'
  ]::TEXT[],
  "readOnlyNotice" TEXT NOT NULL DEFAULT 'Read-only test assistant. It can view permitted gym data, but cannot change records or send messages. Chat history stays on this device.',
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "assistant_policy_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "assistant_policy_configs_confidence_check"
    CHECK ("minimumConfidence" >= 0.7 AND "minimumConfidence" <= 0.99),
  CONSTRAINT "assistant_policy_configs_singleton_check"
    CHECK ("id" = 'global')
);

ALTER TABLE "assistant_policy_configs"
  ALTER COLUMN "enabledIntents" SET DEFAULT ARRAY[
    'MEMBER_SEARCH',
    'EXPIRING_MEMBERS',
    'EXPIRED_MEMBERS',
    'DELETED_MEMBERS',
    'ATTENDANCE_SUMMARY',
    'FINANCE_SUMMARY',
    'GYM_PROFILE',
    'STAFF_LIST',
    'STAFF_ACTIVITY'
  ]::TEXT[];

UPDATE "assistant_policy_configs"
SET "enabledIntents" = ARRAY(
  SELECT DISTINCT intent
  FROM unnest(
    "enabledIntents" || ARRAY[
      'EXPIRING_MEMBERS',
      'DELETED_MEMBERS',
      'STAFF_LIST',
      'STAFF_ACTIVITY'
    ]::TEXT[]
  ) AS intents(intent)
);
