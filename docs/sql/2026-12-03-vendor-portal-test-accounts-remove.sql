-- Vendor portal: remove ONLY the TEST vendors, their users and their TEST jobs / RFQs. NOT RUN by the build session.
-- All-or-nothing. It STOPS (nothing removed) if anything that is not clearly test data hangs off them:
-- a finance record, a job or RFQ whose title does not start with "TEST", an RFQ also sent to a real vendor,
-- an extra user, or an update posted on a site whose name does not start with "TEST".
-- Files in the storage bucket are not removed by SQL: the first SELECT lists their paths for cleanup.
-- Requires the apply script to have been run.

SELECT f."storagePath" FROM "VendorFile" f
WHERE f."vendorId" IN (SELECT "id" FROM "Vendor" WHERE "name" IN ('TEST Vendor Alpha', 'TEST Vendor Beta') AND lower("contactEmail") IN ('ferosem+zanvendor1@gmail.com', 'ferosem+zanvendor2@gmail.com'))
   OR f."rfqId" IN (SELECT i."rfqId" FROM "RfqInvite" i JOIN "Vendor" v ON v."id" = i."vendorId"
                    WHERE v."name" IN ('TEST Vendor Alpha', 'TEST Vendor Beta') AND lower(v."contactEmail") IN ('ferosem+zanvendor1@gmail.com', 'ferosem+zanvendor2@gmail.com'));

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  vids text[];
  uids text[];
  rids text[];
  jids text[];
BEGIN
  SELECT coalesce(array_agg("id"), '{}') INTO vids FROM "Vendor"
    WHERE "name" IN ('TEST Vendor Alpha', 'TEST Vendor Beta') AND lower("contactEmail") IN ('ferosem+zanvendor1@gmail.com', 'ferosem+zanvendor2@gmail.com');
  IF cardinality(vids) = 0 THEN
    RAISE NOTICE 'No TEST vendors found: nothing to remove.';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM "Supplier" WHERE "vendorId" = ANY (vids)) THEN
    RAISE EXCEPTION 'A TEST vendor has a linked Supplier (finance data). Remove nothing; review by hand.';
  END IF;
  IF EXISTS (SELECT 1 FROM "User" WHERE "vendorId" = ANY (vids) AND lower(coalesce("email", '')) NOT IN ('ferosem+zanvendor1@gmail.com', 'ferosem+zanvendor2@gmail.com')) THEN
    RAISE EXCEPTION 'A TEST vendor has a user that is not one of the two TEST accounts. Deactivate or move it first.';
  END IF;
  SELECT coalesce(array_agg("id"), '{}') INTO uids FROM "User" WHERE "vendorId" = ANY (vids);

  SELECT coalesce(array_agg(DISTINCT "rfqId"), '{}') INTO rids FROM "RfqInvite" WHERE "vendorId" = ANY (vids);
  IF EXISTS (SELECT 1 FROM "RfqInvite" WHERE "rfqId" = ANY (rids) AND NOT ("vendorId" = ANY (vids))) THEN
    RAISE EXCEPTION 'A TEST vendor shares an RFQ with a real vendor. Review by hand.';
  END IF;
  IF EXISTS (SELECT 1 FROM "Rfq" WHERE "id" = ANY (rids) AND "title" NOT ILIKE 'TEST%') THEN
    RAISE EXCEPTION 'An RFQ sent to a TEST vendor has a title not starting with TEST. Review by hand.';
  END IF;

  SELECT coalesce(array_agg("id"), '{}') INTO jids FROM "WorkOrder"
    WHERE "vendorId" = ANY (vids) OR "assignedToId" = ANY (uids) OR "rfqId" = ANY (rids);
  IF EXISTS (SELECT 1 FROM "WorkOrder" WHERE "id" = ANY (jids) AND "title" NOT ILIKE 'TEST%') THEN
    RAISE EXCEPTION 'A job of a TEST vendor has a title not starting with TEST. Review by hand.';
  END IF;

  IF EXISTS (SELECT 1 FROM "SiteStageEvent" e JOIN "Site" s ON s."id" = e."siteId"
             WHERE e."createdById" = ANY (uids) AND coalesce(s."companyName", '') NOT ILIKE 'TEST%')
     OR EXISTS (SELECT 1 FROM "SitePhoto" p JOIN "Site" s ON s."id" = p."siteId"
             WHERE p."uploadedById" = ANY (uids) AND coalesce(s."companyName", '') NOT ILIKE 'TEST%') THEN
    RAISE EXCEPTION 'A TEST user posted an update on a site not named TEST... . Review by hand.';
  END IF;

  DELETE FROM "VendorFile" WHERE "vendorId" = ANY (vids) OR "rfqId" = ANY (rids) OR "workOrderId" = ANY (jids);
  DELETE FROM "WorkOrder" WHERE "id" = ANY (jids);              -- events and products cascade
  DELETE FROM "Rfq" WHERE "id" = ANY (rids);                    -- sites, invites, quotes, revisions cascade
  DELETE FROM "WorkOrderEvent" WHERE "actorUserId" = ANY (uids);
  DELETE FROM "SiteStageEvent" WHERE "createdById" = ANY (uids); -- voice notes cascade
  DELETE FROM "SitePhoto" WHERE "uploadedById" = ANY (uids);
  DELETE FROM "NotificationLog" WHERE "recipientId" = ANY (uids);
  UPDATE "Site" SET "vendorId" = NULL WHERE "vendorId" = ANY (vids);
  DELETE FROM "User" WHERE "id" = ANY (uids);                    -- sign-in codes cascade
  DELETE FROM "Vendor" WHERE "id" = ANY (vids);                  -- any other reference makes this fail and roll back
  RAISE NOTICE 'Removed % TEST vendor(s), % user(s), % job(s), % RFQ(s).', cardinality(vids), cardinality(uids), cardinality(jids), cardinality(rids);
END $$;

COMMIT;
