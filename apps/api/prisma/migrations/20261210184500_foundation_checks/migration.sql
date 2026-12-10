-- Checks and the event technician reference that the baseline left to application code.
ALTER TABLE "users" ADD CONSTRAINT "users_email_length" CHECK (char_length("email_normalized") BETWEEN 1 AND 254);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_make_text" CHECK (char_length("make") BETWEEN 1 AND 80 AND "make" ~ '\S');
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_model_text" CHECK (char_length("model") BETWEEN 1 AND 80 AND "model" ~ '\S');
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_due_write_fence_hex" CHECK ("due_write_fence" IS NULL OR "due_write_fence" ~ '^[a-f0-9]{24}$');

ALTER TABLE "serviceRecords" DROP CONSTRAINT "serviceRecords_preventive_triple";
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_preventive_triple" CHECK (
  ("kind" IS NULL AND "cycle_key" IS NULL AND "due_at" IS NULL)
  OR ("kind" = 'preventive' AND char_length("cycle_key") BETWEEN 1 AND 64 AND "due_at" IS NOT NULL)
);

ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
