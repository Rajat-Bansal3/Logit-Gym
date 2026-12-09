CREATE TABLE IF NOT EXISTS "gym_enquiries" (
    "id" TEXT NOT NULL,
    "gymId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "whatsappNumber" TEXT NOT NULL,
    "remarks" TEXT,
    "whatsappOptIn" BOOLEAN NOT NULL DEFAULT FALSE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "gym_enquiries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gym_enquiries_gymId_fkey"
        FOREIGN KEY ("gymId") REFERENCES "gyms"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "gym_enquiries_gymId_createdAt_idx"
    ON "gym_enquiries"("gymId", "createdAt");
