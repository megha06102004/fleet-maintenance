-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('manager', 'technician');

-- CreateEnum
CREATE TYPE "ServiceStatus" AS ENUM ('due', 'booked', 'in_service', 'completed');

-- CreateEnum
CREATE TYPE "ReadingSource" AS ENUM ('initial', 'manual', 'service_completion');

-- CreateEnum
CREATE TYPE "ServiceEventType" AS ENUM ('created', 'statusChanged', 'technicianAssigned', 'technicianUnassigned', 'noteAdded');

-- CreateEnum
CREATE TYPE "PreventiveKind" AS ENUM ('preventive');

-- CreateTable
CREATE TABLE "users" (
    "id" CHAR(24) NOT NULL,
    "email_normalized" VARCHAR(320) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" CHAR(24) NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "user_id" CHAR(24) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "id" CHAR(24) NOT NULL,
    "registration_normalized" VARCHAR(32) NOT NULL,
    "make" VARCHAR(80) NOT NULL,
    "model" VARCHAR(80) NOT NULL,
    "odometer" BIGINT NOT NULL,
    "interval_days" INTEGER NOT NULL,
    "interval_distance" BIGINT NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "baseline_at" TIMESTAMPTZ(3),
    "baseline_odometer" BIGINT,
    "baseline_service_record_id" CHAR(24),
    "initial_odometer_snapshot" BIGINT,
    "due_write_fence" CHAR(24),

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "odometerReadings" (
    "id" CHAR(24) NOT NULL,
    "vehicle_id" CHAR(24) NOT NULL,
    "value" BIGINT NOT NULL,
    "actor_id" CHAR(24) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "effective_at" TIMESTAMPTZ(3) NOT NULL,
    "source" "ReadingSource" NOT NULL,

    CONSTRAINT "odometerReadings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "serviceRecords" (
    "id" CHAR(24) NOT NULL,
    "vehicle_id" CHAR(24) NOT NULL,
    "description" VARCHAR(2000) NOT NULL,
    "status" "ServiceStatus" NOT NULL,
    "version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "scheduled_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "completed_odometer" BIGINT,
    "kind" "PreventiveKind",
    "cycle_key" VARCHAR(64),
    "due_at" TIMESTAMPTZ(3),

    CONSTRAINT "serviceRecords_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "serviceEvents" (
    "id" CHAR(24) NOT NULL,
    "service_record_id" CHAR(24) NOT NULL,
    "sequence" BIGINT NOT NULL,
    "actor_id" CHAR(24),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "type" "ServiceEventType" NOT NULL,
    "status_from" "ServiceStatus",
    "status_to" "ServiceStatus",
    "technician_id" CHAR(24),
    "note_text" VARCHAR(2000),

    CONSTRAINT "serviceEvents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assignments" (
    "id" CHAR(24) NOT NULL,
    "service_record_id" CHAR(24) NOT NULL,
    "technician_id" CHAR(24) NOT NULL,
    "assigned_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alertDismissals" (
    "id" CHAR(24) NOT NULL,
    "actor_id" CHAR(24) NOT NULL,
    "dismissed_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "alertDismissals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_emailNormalized_unique" ON "users"("email_normalized");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tokenHash_unique" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_expiresAt" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "sessions_userId" ON "sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_registrationNormalized_unique" ON "vehicles"("registration_normalized");

-- CreateIndex
CREATE INDEX "vehicles_archivedAt_id" ON "vehicles"("archived_at", "id");

-- CreateIndex
CREATE INDEX "odometerReadings_vehicle_recordedAt_id" ON "odometerReadings"("vehicle_id", "recorded_at", "id");

-- CreateIndex
CREATE INDEX "serviceRecords_vehicleId_id" ON "serviceRecords"("vehicle_id", "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "serviceEvents_record_sequence_unique" ON "serviceEvents"("service_record_id", "sequence");

-- CreateIndex
CREATE INDEX "assignments_technician_record" ON "assignments"("technician_id", "service_record_id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "assignments_record_technician_unique" ON "assignments"("service_record_id", "technician_id");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "odometerReadings" ADD CONSTRAINT "odometerReadings_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "odometerReadings" ADD CONSTRAINT "odometerReadings_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_service_record_id_fkey" FOREIGN KEY ("service_record_id") REFERENCES "serviceRecords"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_service_record_id_fkey" FOREIGN KEY ("service_record_id") REFERENCES "serviceRecords"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alertDismissals" ADD CONSTRAINT "alertDismissals_id_fkey" FOREIGN KEY ("id") REFERENCES "serviceRecords"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alertDismissals" ADD CONSTRAINT "alertDismissals_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Relational predicates Prisma does not express. Public ids stay 24 lowercase hex characters.
ALTER TABLE "users" ADD CONSTRAINT "users_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_token_hash_hex" CHECK ("token_hash" ~ '^[a-f0-9]{64}$');
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_registration_shape" CHECK ("registration_normalized" ~ '^[A-Z0-9]+([ -][A-Z0-9]+)*$');
ALTER TABLE "odometerReadings" ADD CONSTRAINT "odometerReadings_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_description_text" CHECK (char_length("description") BETWEEN 1 AND 2000 AND "description" ~ '\S');
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');
ALTER TABLE "alertDismissals" ADD CONSTRAINT "alertDismissals_id_hex" CHECK ("id" ~ '^[a-f0-9]{24}$');

ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_odometer_safe" CHECK ("odometer" BETWEEN 0 AND 9007199254740991);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_interval_days" CHECK ("interval_days" BETWEEN 1 AND 36500);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_interval_distance" CHECK ("interval_distance" BETWEEN 1 AND 9007199254740991);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_baseline_pair" CHECK (("baseline_at" IS NULL) = ("baseline_odometer" IS NULL));
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_baseline_record" CHECK ("baseline_service_record_id" IS NULL OR "baseline_at" IS NOT NULL);
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_initial_snapshot_safe" CHECK ("initial_odometer_snapshot" IS NULL OR "initial_odometer_snapshot" BETWEEN 0 AND 9007199254740991);
ALTER TABLE "odometerReadings" ADD CONSTRAINT "odometerReadings_value_safe" CHECK ("value" BETWEEN 0 AND 9007199254740991);
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_version_positive" CHECK ("version" >= 1);
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_completed_pair" CHECK (("completed_at" IS NULL) = ("completed_odometer" IS NULL));
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_completed_odometer_safe" CHECK ("completed_odometer" IS NULL OR "completed_odometer" BETWEEN 0 AND 9007199254740991);
ALTER TABLE "serviceRecords" ADD CONSTRAINT "serviceRecords_preventive_triple" CHECK (("kind" IS NULL AND "cycle_key" IS NULL AND "due_at" IS NULL) OR ("kind" = 'preventive' AND "cycle_key" IS NOT NULL AND "due_at" IS NOT NULL));
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_sequence_safe" CHECK ("sequence" BETWEEN 1 AND 9007199254740991);
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_note_text" CHECK ("note_text" IS NULL OR (char_length("note_text") BETWEEN 1 AND 2000 AND "note_text" ~ '\S'));
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_details" CHECK (
  ("type" = 'created' AND "status_from" IS NULL AND "status_to" IS NULL AND "technician_id" IS NULL AND "note_text" IS NULL)
  OR ("type" = 'statusChanged' AND "actor_id" IS NOT NULL AND "status_from" IS NOT NULL AND "status_to" IS NOT NULL AND "technician_id" IS NULL AND "note_text" IS NULL)
  OR ("type" IN ('technicianAssigned', 'technicianUnassigned') AND "actor_id" IS NOT NULL AND "technician_id" IS NOT NULL AND "status_from" IS NULL AND "status_to" IS NULL AND "note_text" IS NULL)
  OR ("type" = 'noteAdded' AND "actor_id" IS NOT NULL AND "note_text" IS NOT NULL AND "status_from" IS NULL AND "status_to" IS NULL AND "technician_id" IS NULL)
);

CREATE UNIQUE INDEX "serviceRecords_vehicle_cycle_unique" ON "serviceRecords" ("vehicle_id", "cycle_key") WHERE "kind" = 'preventive';
CREATE UNIQUE INDEX "serviceRecords_vehicle_active_preventive_unique" ON "serviceRecords" ("vehicle_id") WHERE "kind" = 'preventive' AND "status" IN ('due', 'booked', 'in_service');
CREATE INDEX "serviceRecords_preventive_dueAt_id" ON "serviceRecords" ("due_at", "id") WHERE "kind" = 'preventive' AND "status" = 'due';

ALTER TABLE "serviceEvents" DROP CONSTRAINT "serviceEvents_actor_id_fkey";
ALTER TABLE "serviceEvents" ADD CONSTRAINT "serviceEvents_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_baseline_service_record_id_fkey" FOREIGN KEY ("baseline_service_record_id") REFERENCES "serviceRecords"("id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- Exact runtime privileges. Append-only tables have no update or delete grant.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet_runtime') THEN
    CREATE ROLE fleet_runtime NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet_migrate') THEN
    CREATE ROLE fleet_migrate NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO fleet_runtime, fleet_migrate;
GRANT SELECT ON TABLE "users" TO fleet_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "sessions" TO fleet_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "vehicles" TO fleet_runtime;
GRANT SELECT, INSERT ON TABLE "odometerReadings" TO fleet_runtime;
GRANT SELECT, INSERT ON TABLE "serviceEvents" TO fleet_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "serviceRecords" TO fleet_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "assignments" TO fleet_runtime;
GRANT SELECT, INSERT ON TABLE "alertDismissals" TO fleet_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fleet_migrate;


