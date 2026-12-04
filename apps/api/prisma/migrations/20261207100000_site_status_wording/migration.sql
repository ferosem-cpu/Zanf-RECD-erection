-- Site status update wording (Dec 2026).
-- Stages: Measuring, Measurement done and Structure completed are retired (kept for history and for
-- sites already at them, hidden from pickers). Statuses: relabelled; "Postpone to" now carries a date.
ALTER TABLE "StageDefinition" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "SiteStageEvent" ADD COLUMN IF NOT EXISTS "postponedTo" DATE;

UPDATE "StageDefinition" SET "active" = false WHERE "key" IN ('measuring', 'measurement_done', 'structure_completed');

UPDATE "StatusOption" SET "label" = 'Postpone to' WHERE "domain" = 'site_stage' AND "key" = 'postpone_to_tomorrow';
UPDATE "StatusOption" SET "label" = 'RECD not arrived' WHERE "domain" = 'site_stage' AND "key" = 'material_not_arrived';
UPDATE "StatusOption" SET "label" = 'Cladding is pending' WHERE "domain" = 'site_stage' AND "key" = 'awaiting_scaffolding_materials';
UPDATE "StatusOption" SET "label" = 'Completed' WHERE "domain" = 'site_stage' AND "key" = 'done';
