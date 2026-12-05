-- Persistent, per-gym WhatsApp membership-expiry reminder schedules.
-- Safe to apply repeatedly; existing WhatsApp and membership data is untouched.

CREATE TABLE IF NOT EXISTS "membership_reminder_automations" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "sendTime" TEXT NOT NULL DEFAULT '09:00',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "membership_reminder_automations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "membership_reminder_automations_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "membership_reminder_automations_gymId_key"
  ON "membership_reminder_automations"("gymId");
CREATE INDEX IF NOT EXISTS "membership_reminder_automations_enabled_sendTime_idx"
  ON "membership_reminder_automations"("enabled", "sendTime");

CREATE TABLE IF NOT EXISTS "membership_reminder_rules" (
  "id" TEXT NOT NULL,
  "automationId" TEXT NOT NULL,
  "daysOffset" INTEGER NOT NULL,
  "templateId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "membership_reminder_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "membership_reminder_rules_automationId_fkey"
    FOREIGN KEY ("automationId") REFERENCES "membership_reminder_automations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "membership_reminder_rules_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "whatsapp_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "membership_reminder_rules_automationId_daysOffset_key"
  ON "membership_reminder_rules"("automationId", "daysOffset");
CREATE INDEX IF NOT EXISTS "membership_reminder_rules_templateId_idx"
  ON "membership_reminder_rules"("templateId");
