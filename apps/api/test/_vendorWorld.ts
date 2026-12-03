// A tiny in-memory Prisma for the vendor isolation matrix. It really evaluates `where` (so a missing vendor
// filter shows up as leaked rows) and deliberately IGNORES `select`/`include` (so a response built by spreading
// a database row would carry the secrets planted in the rows).

const isOperatorObject = (v: any) => v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v);
const value = (v: unknown) => (v instanceof Date ? v.getTime() : v);

export function matches(row: any, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]: [string, any]) => {
    if (cond === undefined) return true;
    if (key === "AND") return (Array.isArray(cond) ? cond : [cond]).every((w) => matches(row, w));
    if (key === "OR") return cond.some((w: any) => matches(row, w));
    if (key === "NOT") return !matches(row, cond);
    const field = row?.[key];
    if (cond === null) return field == null;
    if (!isOperatorObject(cond)) return value(field) === value(cond);
    if ("some" in cond) return (field ?? []).some((r: any) => matches(r, cond.some));
    // Fail loudly rather than quietly match nothing: a filter this fake cannot evaluate proves nothing.
    for (const unsupported of ["none", "every", "is", "isNot", "contains", "startsWith", "endsWith"]) {
      if (unsupported in cond) throw new Error("fake db: unsupported operator " + unsupported);
    }
    const ops = ["equals", "not", "in", "notIn", "lt", "lte", "gt", "gte", "mode"];
    if (!Object.keys(cond).some((k) => ops.includes(k))) return field != null && matches(field, cond); // relation filter
    return Object.entries(cond).every(([op, x]: [string, any]) => {
      if (op === "mode") return true;
      if (op === "equals") return cond.mode === "insensitive" ? String(field).toLowerCase() === String(x).toLowerCase() : value(field) === value(x);
      if (op === "not") return x === null ? field != null : isOperatorObject(x) ? !matches(row, { [key]: x }) : value(field) !== value(x);
      if (op === "in") return x.includes(field);
      if (op === "notIn") return !x.includes(field);
      if (field == null) return false;
      const a = value(field) as number, b = value(x) as number;
      return op === "lt" ? a < b : op === "lte" ? a <= b : op === "gt" ? a > b : a >= b;
    });
  });
}

let seq = 0;

/** Delegate over an array of rows. `defaults` fills columns/relations of created rows. */
export function table(rows: any[], defaults: (data: any) => Record<string, unknown> = () => ({}), decorate: (row: any) => void = () => {}) {
  rows.forEach(decorate);
  const copy = (r: any) => (r ? { ...r } : null);
  const find = (where: any) => rows.filter((r) => matches(r, where));
  const apply = (row: any, data: any) => {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      row[k] = v && typeof v === "object" && "increment" in (v as any) ? (row[k] ?? 0) + (v as any).increment : v;
    }
    return row;
  };
  const create = (data: any) => {
    const row = { id: data.id ?? "new" + ++seq, createdAt: new Date(), ...defaults(data), ...data };
    decorate(row);
    rows.push(row);
    return row;
  };
  // Compound unique keys ({ rfqId_vendorId: {...} }) flatten to their fields.
  const flat = (where: any) => Object.fromEntries(Object.entries(where ?? {}).flatMap(([k, v]) => (k.includes("_") ? Object.entries(v as object) : [[k, v]])));
  return {
    rows,
    // Reads return copies, like a real database: later writes must not change what a handler already holds.
    findMany: async (args: any = {}) => find(args.where).slice(args.skip ?? 0, args.take ? (args.skip ?? 0) + args.take : undefined).map(copy),
    findFirst: async (args: any = {}) => copy(find(args.where)[0]),
    findUnique: async (args: any) => copy(find(flat(args.where))[0]),
    findUniqueOrThrow: async (args: any) => { const r = find(flat(args.where))[0]; if (!r) throw new Error("not found"); return copy(r); },
    count: async (args: any = {}) => find(args.where).length,
    create: async ({ data }: any) => create(data),
    createMany: async ({ data }: any) => { for (const d of data) create(d); return { count: data.length }; },
    update: async ({ where, data }: any) => { const r = find(flat(where))[0]; if (!r) throw new Error("not found"); return apply(r, data); },
    updateMany: async ({ where, data }: any) => { const hit = find(where); hit.forEach((r) => apply(r, data)); return { count: hit.length }; },
    upsert: async ({ where, create: c, update }: any) => { const r = find(flat(where))[0]; return r ? apply(r, update) : create(c); },
    deleteMany: async ({ where }: any) => {
      const hit = find(where);
      for (const r of hit) rows.splice(rows.indexOf(r), 1);
      return { count: hit.length };
    },
  };
}

/** Strings planted in rows that no vendor response may ever contain. */
export const SECRETS = [
  "SECRET-VALUE", "SECRET-CUSTOMER", "SECRET-PHONE", "SECRET-EMAIL", "SECRET-HASH", "SECRET-COMPLETION",
  "SECRET-GSTIN", "SECRET-OTHER-VENDOR", "SECRET-STAFF-SURNAME", "SECRET-ATTACHMENT", "SECRET-REJECTED",
];

const siteRow = (id: string, vendorId: string | null, name: string) => ({
  id, vendorId, companyName: name, address: name + " address", addressParts: { city: "Testville" }, gpsLat: "12.5", gpsLng: "77.5",
  currentStage: { label: "Erection" },
  order: { value: "SECRET-VALUE", customer: { name: "SECRET-CUSTOMER", phone: "SECRET-PHONE" } },
  contacts: [{ name: "x", phone: "SECRET-PHONE" }],
  workOrders: [] as any[],
});

export function jobWorld() {
  const siteA = siteRow("siteA", "vA", "TEST Site A");
  const siteB = siteRow("siteB", "vB", "TEST Site B");
  const actor = (name: string, vendorId: string | null) => ({ name, vendorId, passwordHash: "SECRET-HASH", email: "SECRET-EMAIL" });
  const events = [
    { id: "e1", kind: "status", fromStatus: null, toStatus: "assigned", note: "SECRET-OTHER-VENDOR staff", createdAt: new Date(), actor: actor("Staff SECRET-STAFF-SURNAME", null) },
    { id: "e2", kind: "note", note: "mine", createdAt: new Date(), actor: actor("Alpha Person", "vA") },
    { id: "e3", kind: "note", note: "SECRET-OTHER-VENDOR note", createdAt: new Date(), actor: actor("Beta Person", "vB") },
  ];
  const job = (id: string, vendorId: string, site: any, status: string, extra: Record<string, unknown> = {}) => ({
    id, vendorId, siteId: site.id, site, status, workOrderNumber: "WO-" + id, title: "Title " + id, taskType: "installation", instructions: "Do it",
    vendorNotes: "Gate 2", dueDate: null as Date | null, scheduledDate: null, startedAt: null, createdById: "staff", completionNotes: "SECRET-COMPLETION",
    createdBy: actor("Staff", null), products: [{ product: { name: "RECD", model: "M1" } }], events: id === "jobA" ? events : [], ...extra,
  });
  const jobs = [
    job("jobA", "vA", siteA, "assigned", { dueDate: new Date(Date.now() + 86400_000) }),
    job("draftA", "vA", siteA, "draft"),
    job("jobB", "vB", siteB, "assigned", { title: "SECRET-OTHER-VENDOR job" }),
  ];
  siteA.workOrders = jobs.filter((j) => j.siteId === "siteA");
  siteB.workOrders = jobs.filter((j) => j.siteId === "siteB");
  const author = (vendorId: string | null) => ({ vendorId, email: "SECRET-EMAIL" });
  const stageEvent = (id: string, siteId: string, vendorId: string | null, comment: string) => ({
    id, siteId, comment, createdAt: new Date(), stageDefinition: { label: "Erection" }, statusOption: { label: "Done" }, createdBy: author(vendorId), createdById: "x",
  });
  return {
    workOrder: table(jobs),
    workOrderEvent: table([]),
    site: table([siteA, siteB]),
    siteStageEvent: table([
      stageEvent("se1", "siteA", "vA", "our comment"),
      stageEvent("se2", "siteA", "vB", "SECRET-OTHER-VENDOR comment"),
      stageEvent("se3", "siteB", "vB", "SECRET-OTHER-VENDOR site b"),
    ]),
    user: table([
      { id: "vendorA", name: "Alpha Person", email: "alpha@example.test", passwordHash: "SECRET-HASH", vendorId: "vA", isActive: true },
      { id: "vendorB", name: "Beta Person", email: "beta@example.test", vendorId: "vB", isActive: true },
    ]),
    rfq: table([]),
    rfqSite: table([]),
    rfqInvite: table([]),
    rfqQuote: table([]),
    rfqQuoteRevision: table([]),
    vendorFile: table([]),
    documentSequence: table([]),
    bill: table([]),
    paymentMade: table([]),
    vendor: table([
      { id: "vA", name: "TEST Vendor Alpha", status: "approved", contactPhone: "SECRET-PHONE" },
      { id: "vB", name: "TEST Vendor Beta", status: "approved" },
    ]),
  };
}

export function withTransaction<T extends object>(db: T): T & { $transaction: (fn: any) => Promise<any> } {
  const full = db as T & { $transaction: (fn: any) => Promise<any> };
  full.$transaction = async (fn: any) => fn(full);
  return full;
}

export const B_AMOUNT = "987654.32";

/** jobWorld plus RFQs: one sent to both vendors (B has quoted), one only to A, a draft, and one cancelled unsent. */
export function rfqWorld(now = new Date()) {
  const world = jobWorld();
  const soon = new Date(now.getTime() + 86400_000);
  const rfqInvite = table(
    [["both", "vA"], ["both", "vB"], ["onlyA", "vA"], ["draft", "vA"], ["unsent", "vA"]].map(([rfqId, vendorId]) => ({
      id: `i-${rfqId}-${vendorId}`, rfqId, vendorId, declinedAt: null, firstViewedAt: null, declineReason: null,
    })),
    () => ({ declinedAt: null, firstViewedAt: null, declineReason: null }),
  );
  const withInvites = (r: any) => Object.defineProperty(r, "invites", { enumerable: true, configurable: true, get: () => rfqInvite.rows.filter((i) => i.rfqId === r.id) });
  const rfqRow = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
    id, rfqNumber: "RFQ/2026-27/" + id, title: "TEST " + id, scope: "Scope of " + id, status, dueAt: soon, createdById: "staff",
    sentAt: status === "draft" ? null : now, closedAt: null, awardedQuoteId: null, createdAt: now, ...extra,
  });
  const rfq = table(
    [rfqRow("both", "sent"), rfqRow("onlyA", "sent"), rfqRow("draft", "draft"), rfqRow("unsent", "cancelled", { sentAt: null })],
    () => ({ sentAt: null, closedAt: null, awardedQuoteId: null }),
    withInvites,
  );
  const quote = (id: string, rfqId: string, vendorId: string, amount: string) => ({
    id, rfqId, vendorId, amount, gstPercent: "18.00", notes: vendorId === "vB" ? "SECRET-OTHER-VENDOR quote" : "ours", validUntil: null,
    leadTimeDays: 10, status: "submitted", revision: 1, submittedById: vendorId, submittedAt: now,
  });
  const rfqQuote = table([quote("qB", "both", "vB", B_AMOUNT), quote("qA1", "onlyA", "vA", "1000.00")]);
  const withRfq = (f: any) => Object.defineProperty(f, "rfq", { enumerable: true, configurable: true, get: () => rfq.rows.find((r) => r.id === f.rfqId) ?? null });
  const fileRow = (id: string, vendorId: string | null, kind: string, extra: Record<string, unknown>) => ({
    id, vendorId, kind, rfqId: null, quoteId: null, workOrderId: null, stageEventId: null, fileName: id + ".pdf", mimeType: "application/pdf",
    sizeBytes: 12, createdAt: now, storagePath: "vendor/" + id, uploadedByUserId: vendorId === "vA" ? "vendorA" : vendorId === "vB" ? "vendorB" : "staff", ...extra,
  });
  const vendorFile = table(
    [
      fileRow("staffDoc", null, "rfq_doc", { rfqId: "onlyA" }),
      fileRow("draftDoc", null, "rfq_doc", { rfqId: "draft" }),
      fileRow("quoteDocB", "vB", "quote_doc", { rfqId: "both", fileName: "SECRET-OTHER-VENDOR.pdf" }),
      fileRow("quoteDocA", "vA", "quote_doc", { rfqId: "onlyA" }),
      fileRow("photoA", "vA", "status_photo", { workOrderId: "jobA" }),
    ],
    () => ({ stageEventId: null, quoteId: null, rfqId: null, workOrderId: null }),
    withRfq,
  );
  world.siteStageEvent.rows.push(
    { id: "seMine", siteId: "siteA", createdById: "vendorA", comment: "posted", createdAt: now, stageDefinition: { label: "Erection" }, statusOption: { label: "Done" }, createdBy: { vendorId: "vA" } } as any,
  );
  return {
    ...world,
    rfq,
    rfqInvite,
    rfqQuote,
    vendorFile,
    rfqQuoteRevision: table([]),
    rfqSite: table([{ rfqId: "both", siteId: "siteA" }, { rfqId: "onlyA", siteId: "siteA" }]),
    documentSequence: table([], () => ({})),
  };
}

export function fakeStorage() {
  const files = new Map<string, Buffer>();
  return {
    files,
    put: async (path: string, bytes: Buffer) => { files.set(path, bytes); },
    get: async (path: string) => files.get(path) ?? Buffer.from("%PDF-stored"),
    remove: async (paths: string[]) => { paths.forEach((p) => files.delete(p)); },
  };
}

export const PDF = Buffer.from("%PDF-1.4 test file body");
export const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
