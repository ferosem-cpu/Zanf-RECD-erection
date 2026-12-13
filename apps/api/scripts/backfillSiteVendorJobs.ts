/**
 * One-off backfill (Dec 2026): give every open site that has a vendor but no live job of that vendor its job,
 * through the same code as /sites/:id/assign-vendor (services/siteVendorJob.ts).
 *
 *   npx tsx scripts/backfillSiteVendorJobs.ts --by <staff e-mail> [--vendor <vendorId>] [--apply] [--notify]
 *
 * Without --apply it only lists what it would create. --notify sends each new job's usual notices (e-mail /
 * in-app to the vendor's members and the WhatsApp job notice, subject to the vendor WhatsApp switch); without it
 * the jobs are created silently. Needs DATABASE_URL (and the notice settings when --notify is used).
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { ensureSiteVendorJob, siteIsOpen } from "../src/services/siteVendorJob";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const notify = process.argv.includes("--notify");
  const by = arg("--by");
  const vendorFilter = arg("--vendor");
  if (!by) throw new Error("--by <staff e-mail> is required (recorded as the jobs' creator)");
  const staff = await prisma.user.findFirst({ where: { email: by, vendorId: null, customerId: null, isActive: true }, select: { id: true, name: true } });
  if (!staff) throw new Error("No active staff user with that e-mail");

  const sites = await prisma.site.findMany({
    where: { vendorId: vendorFilter ? vendorFilter : { not: null }, archivedAt: null },
    select: { id: true, companyName: true, address: true, vendorId: true, assignedEngineerId: true, archivedAt: true, currentStage: { select: { key: true } } },
    orderBy: { createdAt: "asc" },
  });
  const open = sites.filter(siteIsOpen);
  console.log(`${open.length} open site(s) with a vendor${vendorFilter ? " (vendor " + vendorFilter + ")" : ""}; ${apply ? "creating" : "dry run"}, notices ${notify ? "ON" : "off"}`);

  const created: { id: string; vendorId: string }[] = [];
  for (const site of open) {
    if (!apply) {
      const has = await prisma.workOrder.findFirst({ where: { siteId: site.id, vendorId: site.vendorId!, status: { not: "cancelled" } }, select: { workOrderNumber: true } });
      console.log(`${has ? "skip (has " + has.workOrderNumber + ")" : "would create"}  ${site.currentStage.key.padEnd(15)} ${site.companyName ?? ""} - ${(site.address ?? "").slice(0, 40)}`);
      continue;
    }
    const job = await prisma.$transaction((tx) => ensureSiteVendorJob(tx, { site, vendorId: site.vendorId!, createdById: staff.id }));
    console.log(`${job ? "created " + job.workOrderNumber : "skip (has a job)"}  ${site.currentStage.key.padEnd(15)} ${site.companyName ?? ""}`);
    if (job) created.push({ id: job.id, vendorId: site.vendorId! });
  }

  if (apply && notify && created.length) {
    const { noticeAssigned } = await import("../src/services/vendorJobNotice");
    for (const c of created) {
      const job = await prisma.workOrder.findUnique({ where: { id: c.id }, include: { site: true } });
      if (job) await noticeAssigned(c.vendorId, job);
    }
  }
  console.log(apply ? `Done: ${created.length} job(s) created.` : "Dry run only. Add --apply to create.");
}

main()
  .catch((err) => { console.error("FAILED:", err instanceof Error ? err.message : err); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
