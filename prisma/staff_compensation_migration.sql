-- Add optional staff compensation and joining date fields.
ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "salaryAmount" DECIMAL(10, 2);

ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "dateJoined" DATE;
