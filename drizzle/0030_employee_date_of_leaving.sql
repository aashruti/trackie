-- Last working day of an employee who has left. Payroll pays a leaver up to and
-- including this date in their final payroll month, and stops after it.
ALTER TABLE "employee_profiles" ADD COLUMN IF NOT EXISTS "date_of_leaving" date;
