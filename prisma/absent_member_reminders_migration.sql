CREATE TABLE IF NOT EXISTS "absent_member_reminder_automations" (
    "id" TEXT NOT NULL,
    "gymId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
    "sendTime" TEXT NOT NULL DEFAULT '09:00',
    "templateId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "absent_member_reminder_automations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "absent_member_reminder_automations_gymId_fkey"
        FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "absent_member_reminder_automations_templateId_fkey"
        FOREIGN KEY ("templateId") REFERENCES "whatsapp_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "absent_member_reminder_automations_gymId_key"
    ON "absent_member_reminder_automations"("gymId");
CREATE INDEX IF NOT EXISTS "absent_member_reminder_automations_enabled_sendTime_idx"
    ON "absent_member_reminder_automations"("enabled", "sendTime");
CREATE INDEX IF NOT EXISTS "absent_member_reminder_automations_templateId_idx"
    ON "absent_member_reminder_automations"("templateId");
