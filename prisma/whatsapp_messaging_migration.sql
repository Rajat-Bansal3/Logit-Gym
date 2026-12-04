-- WhatsApp messaging wallet, consent, template and audit tables.
-- Additive and idempotent: no existing tables or data are removed.

DO $$ BEGIN
  CREATE TYPE "WhatsAppTemplateCategory" AS ENUM ('UTILITY', 'MARKETING');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "WhatsAppTemplateCategory" ADD VALUE IF NOT EXISTS 'AUTHENTICATION';

DO $$ BEGIN
  CREATE TYPE "WhatsAppMessageStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "WhatsAppMessageStatus" ADD VALUE IF NOT EXISTS 'QUEUED';
ALTER TYPE "WhatsAppMessageStatus" ADD VALUE IF NOT EXISTS 'DELIVERED';
ALTER TYPE "WhatsAppMessageStatus" ADD VALUE IF NOT EXISTS 'READ';
ALTER TYPE "WhatsAppMessageStatus" ADD VALUE IF NOT EXISTS 'UNKNOWN';
ALTER TYPE "WhatsAppMessageStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

DO $$ BEGIN
  CREATE TYPE "WhatsAppWalletTransactionKind" AS ENUM
    ('TOP_UP', 'MESSAGE_CHARGE', 'MESSAGE_REFUND');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "whatsapp_global_settings" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "pricePerMessagePaise" INTEGER,
  "utilityPricePerMessagePaise" INTEGER NOT NULL DEFAULT 25,
  "marketingPricePerMessagePaise" INTEGER NOT NULL DEFAULT 100,
  "lowBalanceThresholdPaise" INTEGER NOT NULL DEFAULT 2000,
  "providerName" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_global_settings_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "whatsapp_global_settings"
  ADD COLUMN IF NOT EXISTS "utilityPricePerMessagePaise" INTEGER NOT NULL DEFAULT 25;
ALTER TABLE "whatsapp_global_settings"
  ADD COLUMN IF NOT EXISTS "marketingPricePerMessagePaise" INTEGER NOT NULL DEFAULT 100;
ALTER TABLE "whatsapp_global_settings"
  ALTER COLUMN "utilityPricePerMessagePaise" SET DEFAULT 25;
ALTER TABLE "whatsapp_global_settings"
  ALTER COLUMN "marketingPricePerMessagePaise" SET DEFAULT 100;

UPDATE "whatsapp_global_settings"
SET "utilityPricePerMessagePaise" = 25, "updatedAt" = CURRENT_TIMESTAMP
WHERE "utilityPricePerMessagePaise" = 23;
UPDATE "whatsapp_global_settings"
SET "marketingPricePerMessagePaise" = 100, "updatedAt" = CURRENT_TIMESTAMP
WHERE "marketingPricePerMessagePaise" = 90;
UPDATE "whatsapp_global_settings"
SET "pricePerMessagePaise" = 100, "updatedAt" = CURRENT_TIMESTAMP
WHERE "pricePerMessagePaise" = 90;

CREATE TABLE IF NOT EXISTS "birthday_automations" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "sendTime" TEXT NOT NULL DEFAULT '09:00',
  "templateId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "birthday_automations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "whatsapp_templates" (
  "id" TEXT NOT NULL,
  "category" "WhatsAppTemplateCategory" NOT NULL,
  "externalTemplateKey" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "previewText" TEXT NOT NULL,
  "variableNames" JSONB NOT NULL DEFAULT '[]',
  "providerApproved" BOOLEAN NOT NULL DEFAULT FALSE,
  "isVisible" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_templates_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "whatsapp_templates" ADD COLUMN IF NOT EXISTS "providerTemplateId" TEXT;
ALTER TABLE "whatsapp_templates" ADD COLUMN IF NOT EXISTS "providerConfigId" TEXT;
ALTER TABLE "whatsapp_templates" ADD COLUMN IF NOT EXISTS "providerStatus" TEXT NOT NULL DEFAULT 'LOCAL_ONLY';
ALTER TABLE "whatsapp_templates" ADD COLUMN IF NOT EXISTS "providerRejectionReason" TEXT;
ALTER TABLE "whatsapp_templates" ADD COLUMN IF NOT EXISTS "providerComponents" JSONB NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS "whatsapp_wallets" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "balancePaise" INTEGER NOT NULL DEFAULT 0,
  "utilityFreeUsed" INTEGER NOT NULL DEFAULT 0,
  "utilityFreeReserved" INTEGER NOT NULL DEFAULT 0,
  "utilityFreeGranted" INTEGER NOT NULL DEFAULT 0,
  "lowBalanceAlertSent" BOOLEAN NOT NULL DEFAULT FALSE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_wallets_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "whatsapp_wallets"
  ADD COLUMN IF NOT EXISTS "utilityFreeGranted" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "whatsapp_wallet_ledger" (
  "id" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "kind" "WhatsAppWalletTransactionKind" NOT NULL,
  "amountPaise" INTEGER NOT NULL,
  "balanceBefore" INTEGER NOT NULL,
  "balanceAfter" INTEGER NOT NULL,
  "note" TEXT,
  "reference" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_wallet_ledger_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "whatsapp_consents" (
  "id" TEXT NOT NULL,
  "memberId" TEXT NOT NULL,
  "utilityOptIn" BOOLEAN NOT NULL DEFAULT FALSE,
  "marketingOptIn" BOOLEAN NOT NULL DEFAULT FALSE,
  "utilityOptedInAt" TIMESTAMP(3),
  "marketingOptedInAt" TIMESTAMP(3),
  "utilityOptedOutAt" TIMESTAMP(3),
  "marketingOptedOutAt" TIMESTAMP(3),
  "recordedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_consents_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "whatsapp_consents"
  ADD COLUMN IF NOT EXISTS "recordedBy" TEXT;
ALTER TABLE "whatsapp_consents"
  ADD COLUMN IF NOT EXISTS "utilityOptedOutAt" TIMESTAMP(3);
ALTER TABLE "whatsapp_consents"
  ADD COLUMN IF NOT EXISTS "marketingOptedOutAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "whatsapp_messages" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "memberId" TEXT,
  "memberIdSnapshot" TEXT NOT NULL,
  "templateId" TEXT,
  "templateKeySnapshot" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "recipientName" TEXT NOT NULL,
  "recipientPhone" TEXT NOT NULL,
  "category" "WhatsAppTemplateCategory" NOT NULL,
  "provider" TEXT NOT NULL,
  "status" "WhatsAppMessageStatus" NOT NULL DEFAULT 'PENDING',
  "sentAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "providerStatusAt" TIMESTAMP(3),
  "failureReason" TEXT,
  "failureCode" TEXT,
  "providerMessageId" TEXT,
  "isFree" BOOLEAN NOT NULL DEFAULT FALSE,
  "freeQuotaFinalized" BOOLEAN NOT NULL DEFAULT FALSE,
  "chargePaise" INTEGER NOT NULL DEFAULT 0,
  "refundedPaise" INTEGER NOT NULL DEFAULT 0,
  "balanceBefore" INTEGER NOT NULL,
  "balanceAfter" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "providerStatusAt" TIMESTAMP(3);
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "refundedPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "whatsapp_messages"
  ADD COLUMN IF NOT EXISTS "freeQuotaFinalized" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "whatsapp_templates"
  DROP CONSTRAINT IF EXISTS "whatsapp_templates_externalTemplateKey_key";
DROP INDEX IF EXISTS "whatsapp_templates_externalTemplateKey_key";
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_templates_externalTemplateKey_language_key"
  ON "whatsapp_templates"("externalTemplateKey", "language");
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_templates_providerTemplateId_key"
  ON "whatsapp_templates"("providerTemplateId");
CREATE INDEX IF NOT EXISTS "whatsapp_templates_isVisible_category_idx"
  ON "whatsapp_templates"("isVisible", "category");
CREATE INDEX IF NOT EXISTS "whatsapp_templates_providerConfigId_providerStatus_idx"
  ON "whatsapp_templates"("providerConfigId", "providerStatus");
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_wallets_gymId_key"
  ON "whatsapp_wallets"("gymId");
CREATE INDEX IF NOT EXISTS "members_gym_birthday_month_day_idx"
  ON "members"(
    "gymId",
    (EXTRACT(MONTH FROM "dateOfBirth")),
    (EXTRACT(DAY FROM "dateOfBirth"))
  )
  WHERE "isDeleted" = FALSE AND "dateOfBirth" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "birthday_automations_gymId_key"
  ON "birthday_automations"("gymId");
CREATE INDEX IF NOT EXISTS "birthday_automations_enabled_sendTime_idx"
  ON "birthday_automations"("enabled", "sendTime");
CREATE INDEX IF NOT EXISTS "whatsapp_wallets_balancePaise_idx"
  ON "whatsapp_wallets"("balancePaise");
CREATE INDEX IF NOT EXISTS "whatsapp_wallet_ledger_walletId_createdAt_idx"
  ON "whatsapp_wallet_ledger"("walletId", "createdAt");
CREATE INDEX IF NOT EXISTS "whatsapp_wallet_ledger_reference_idx"
  ON "whatsapp_wallet_ledger"("reference");
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_consents_memberId_key"
  ON "whatsapp_consents"("memberId");
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_messages_gymId_idempotencyKey_key"
  ON "whatsapp_messages"("gymId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_gymId_createdAt_idx"
  ON "whatsapp_messages"("gymId", "createdAt");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_memberIdSnapshot_createdAt_idx"
  ON "whatsapp_messages"("memberIdSnapshot", "createdAt");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_status_createdAt_idx"
  ON "whatsapp_messages"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_providerMessageId_idx"
  ON "whatsapp_messages"("providerMessageId");

CREATE TABLE IF NOT EXISTS "whatsapp_provider_webhook_config" (
  "id" TEXT NOT NULL DEFAULT 'omni',
  "endpointId" TEXT NOT NULL,
  "encryptedSecret" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_provider_webhook_config_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_provider_webhook_config_endpointId_key"
  ON "whatsapp_provider_webhook_config"("endpointId");

CREATE TABLE IF NOT EXISTS "whatsapp_provider_webhook_events" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_provider_webhook_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_provider_webhook_events_eventId_key"
  ON "whatsapp_provider_webhook_events"("eventId");
CREATE INDEX IF NOT EXISTS "whatsapp_provider_webhook_events_occurredAt_idx"
  ON "whatsapp_provider_webhook_events"("occurredAt");

DO $$ BEGIN
  ALTER TABLE "whatsapp_wallets" ADD CONSTRAINT "whatsapp_wallets_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "whatsapp_wallet_ledger" ADD CONSTRAINT "whatsapp_wallet_ledger_walletId_fkey"
    FOREIGN KEY ("walletId") REFERENCES "whatsapp_wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_memberId_fkey"
    FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_walletId_fkey"
    FOREIGN KEY ("walletId") REFERENCES "whatsapp_wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_memberId_fkey"
    FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "whatsapp_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "birthday_automations" ADD CONSTRAINT "birthday_automations_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "birthday_automations" ADD CONSTRAINT "birthday_automations_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "whatsapp_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
