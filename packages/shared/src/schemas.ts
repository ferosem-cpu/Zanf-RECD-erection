import { z } from "zod";

// Emails are matched against the DB with a plain case-sensitive equality check (Postgres
// `text`, no citext), so every login surface normalizes the input the same way *before*
// validating shape - otherwise a customer typing "Sales.Mangalore@..." instead of the stored
// "sales.mangalore@..." gets silently treated as "no such account" with no error anywhere
// (findEmailOtpEligibleUser deliberately returns a generic "if registered..." response either
// way). Trim first so stray whitespace doesn't fail the .email() check, lowercase after so the
// check itself still runs against a normal-looking address.
const normalizedEmail = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.string().email());

export const loginSchema = z.object({
  email: normalizedEmail,
  password: z.string().min(8),
});

export const requestOtpSchema = z.object({
  phone: z.string().min(8),
});

/**
 * Email+OTP login for customers/vendors, as an alternative identifier to phone
 * (customer) or password (vendor). Same OTP mechanics as requestOtpSchema/verifyOtpSchema,
 * just keyed by email instead of phone - see auth.ts's /auth/email-otp/* routes.
 */
export const requestEmailOtpSchema = z.object({
  email: normalizedEmail,
});

export const verifyEmailOtpSchema = z.object({
  email: normalizedEmail,
  code: z.string().length(6),
});

// vendor.zanf.org sign-in code over WhatsApp: exactly one of phone or e-mail identifies the account. Strict, so a
// request can't carry a recipient, user id or message text. A phone here is only a lookup key.
const waPhone = z.string().trim().min(1).max(40);
const waCode = z.string().regex(/^\d{6}$/);
export const requestVendorWaOtpSchema = z.union([
  z.object({ phone: waPhone }).strict(),
  z.object({ email: normalizedEmail }).strict(),
]);
export const verifyVendorWaOtpSchema = z.union([
  z.object({ phone: waPhone, code: waCode }).strict(),
  z.object({ email: normalizedEmail, code: waCode }).strict(),
]);

export const googleLoginSchema = z.object({
  /** The ID token returned by Google Identity Services' credential callback (a signed JWT). */
  credential: z.string().min(1),
});

export const verifyOtpSchema = z.object({
  phone: z.string().min(8),
  code: z.string().length(6),
});

export const createOrderSchema = z.object({
  customerId: z.string(),
  productId: z.string(),
  quantity: z.number().int().positive(),
  // Optional: a sales-created order should still set these, but they're nullable on the
  // model to support operational orders created without commercial figures yet (e.g. a
  // site added before pricing is finalized) - filled in later via the order edit flow.
  value: z.number().nonnegative().optional(),
  orderDate: z.string().datetime().optional(),
  promisedDeliveryDate: z.string().datetime().optional(),
  plannedExhaustHookupType: z.string().optional(),
  // Customer self-service order requests (Customer Portal "New Order") only - ignored/unused
  // for staff-created orders. siteAddress seeds the new site's address so Ops isn't starting
  // from a blank site; customerNotes is a free-text field for site details/special requests.
  siteAddress: z.string().optional(),
  customerNotes: z.string().optional(),
});

/** Edit an existing order's own fields - product, commercial figures, dates, customer PO
 * reference. Deliberately excludes customerId (an order doesn't move between customers -
 * delete and recreate instead) and the customer-self-service-only fields (siteAddress,
 * customerNotes, requestedByCustomer) which only make sense at creation time. */
export const updateOrderSchema = z.object({
  productId: z.string().optional(),
  quantity: z.number().int().positive().optional(),
  value: z.number().nonnegative().nullable().optional(),
  orderDate: z.string().datetime().optional(),
  promisedDeliveryDate: z.string().datetime().nullable().optional(),
  actualDispatchDate: z.string().datetime().nullable().optional(),
  plannedExhaustHookupType: z.string().nullable().optional(),
  customerPoNumber: z.string().nullable().optional(),
  customerPoDate: z.string().datetime().nullable().optional(),
});

/** Adds another RECD product to an existing order/site (same order, multiple units). */
export const addOrderLineItemSchema = z.object({
  productId: z.string(),
  quantity: z.number().int().positive(),
});

/**
 * Creates a sibling Order+Site for another RECD delivered to the same physical location -
 * same address/companyName/vendor as the source site, reset to the first stage, but its
 * own orderNumber so it's tracked (and, later, invoiced/dispatched) independently.
 */
export const cloneOrderForSiteSchema = z.object({
  productId: z.string(),
  quantity: z.number().int().positive(),
});

export const createStageEventSchema = z.object({
  stageDefinitionId: z.string(),
  statusOptionId: z.string(),
  comment: z.string().min(1, "Comment is required"),
  photoUrl: z.string().url().optional(),
  /** Explicitly reopen a stage that is already Done (or move the site back to an earlier stage). */
  reopen: z.boolean().optional(),
  /** Status "Postpone to" only: the new date, YYYY-MM-DD (defaults to tomorrow when omitted). */
  postponedTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
});

/** Spoken languages the voice status button expects (always auto-detected; anything else is stored as "other"). */
export const VOICE_LANGUAGES = ["ml", "ta", "kn", "hi", "en"] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

/** Confirm step of a spoken update: the checked English comment plus the same recording that was transcribed. */
export const confirmVoiceStatusSchema = z.object({
  stageDefinitionId: z.string(),
  statusOptionId: z.string(),
  comment: z.string().trim().min(1, "Comment is required").max(4000),
  audioBase64: z.string().min(1).max(3_400_000),
  mimeType: z.string().max(100),
  voiceToken: z.string().max(40_000),
  /** Explicitly reopen a stage that is already Done (or move the site back to an earlier stage). */
  reopen: z.boolean().optional(),
  /** Status "Postpone to" only: the new date, YYYY-MM-DD (defaults to tomorrow when omitted). */
  postponedTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
});

export const confirmExhaustHookupSchema = z.object({
  confirmedExhaustHookupType: z.string(),
  matchesPlan: z.boolean(),
});

export const uploadSitePhotoSchema = z.object({
  checkpointId: z.string(),
  photoUrl: z.string().url(),
  caption: z.string().optional(),
});

export const updateSiteLocationSchema = z.object({
  address: z.string().optional(),
  gpsLat: z.number().min(-90).max(90).nullable().optional(),
  gpsLng: z.number().min(-180).max(180).nullable().optional(),
});

/** Site's own identity fields - end-client/site-owner name and address, editable independent of location capture. */
export const updateSiteDetailsSchema = z.object({
  companyName: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
});

export const createSiteContactSchema = z.object({
  name: z.string().min(1, "Name is required"),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  role: z.string().optional(),
});

export const updateSiteContactSchema = createSiteContactSchema.partial();

/** Bulk-set all document requirements for a site in one call (the UI presents them as a table). */
export const setSiteDocumentRequirementsSchema = z.object({
  requirements: z.array(
    z.object({
      requirementTypeId: z.string(),
      required: z.boolean(),
      status: z.string().optional(),
      documentUrl: z.string().url().optional(),
      notes: z.string().optional(),
    }),
  ),
});

export const upsertRecdDeliverySchema = z.object({
  productId: z.string().nullable().optional(),
  quantity: z.number().int().positive().nullable().optional(),
  deliveryStatus: z.string().optional(),
  statusNote: z.string().nullable().optional(),
  priority: z.number().int().nullable().optional(),
  expectedDate: z.string().datetime().nullable().optional(),
  actualDate: z.string().datetime().nullable().optional(),
});

export const createComplaintSchema = z.object({
  siteId: z.string(),
  category: z.string(),
  description: z.string().min(1),
  severity: z.enum(["low", "medium", "high", "critical"]),
});

export const updateComplaintStatusSchema = z.object({
  status: z.string(),
  rootCause: z.string().optional(),
  resolutionNotes: z.string().optional(),
  /** Only complaint managers (service team / management) may (re)assign; field engineers cannot. */
  assignedToId: z.string().nullable().optional(),
});

export const createWorkOrderSchema = z.object({
  siteId: z.string(),
  taskType: z.string(),
  title: z.string().min(1),
  instructions: z.string().optional(),
  scheduledDate: z.string().datetime().optional(),
  assignedToId: z.string().optional(),
  productIds: z.array(z.string()).optional(),
  /** Vendor portal: give the job to an approved vendor (work-order managers only). */
  vendorId: z.string().min(1).optional(),
  dueDate: z.string().datetime().optional(),
  vendorNotes: z.string().max(4000).optional(),
});

export const updateWorkOrderSchema = z.object({
  status: z.string().optional(),
  title: z.string().min(1).optional(),
  instructions: z.string().optional(),
  taskType: z.string().optional(),
  scheduledDate: z.string().datetime().nullable().optional(),
  /** Only work-order managers may (re)assign; field engineers cannot. */
  assignedToId: z.string().nullable().optional(),
  vendorId: z.string().min(1).nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  vendorNotes: z.string().max(4000).nullable().optional(),
  completionNotes: z.string().optional(),
  completionPhotoUrl: z.string().url().optional(),
});

export const resolvePendingActionSchema = z.object({
  resolution: z.string(),
  notes: z.string().optional(),
});

export const createUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  roleKey: z.string(),
  phone: z.string().optional(),
  title: z.string().optional(),
  /** Required when adding an erection engineer who belongs to an approved vendor. */
  vendorId: z.string().optional(),
});

export const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  roleKey: z.string().optional(),
  phone: z.string().optional(),
  title: z.string().optional(),
});

export const notificationPreferenceSchema = z.object({
  channels: z.array(z.enum(["in_app", "email", "sms", "whatsapp", "telegram"])),
});

export const createCustomerSchema = z.object({
  name: z.string().min(1),
  address: z.string().optional(),
  gstin: z.string().optional(),
  // Billing state - place-of-supply for GST (drives IGST vs CGST/SGST) on quotations/invoices.
  state: z.string().optional(),
  contactName: z.string().min(1),
  // Phone is the customer's login credential (Order ID + phone -> OTP), so it is required.
  contactPhone: z.string().min(6),
  contactEmail: z.string().email().optional(),
});

export const updateCustomerSchema = z.object({
  name: z.string().min(1).optional(),
  address: z.string().optional(),
  gstin: z.string().optional(),
  state: z.string().optional(),
  contactName: z.string().min(1).optional(),
  contactPhone: z.string().min(6).optional(),
  contactEmail: z.string().email().optional(),
  openingBalance: z.number().optional(),
  openingBalanceDate: z.string().optional(),
});

export const createProductSchema = z.object({
  name: z.string().min(1),
  model: z.string().min(1),
  ratingSpec: z.string().optional(),
  capacityKva: z.number().optional(),
  warrantyMonths: z.number().int().optional(),
  shape: z.enum(["cylinder", "triangle", "rectangle"]).optional(),
  dimensions: z.string().optional(),
  weightKg: z.number().optional(),
  silencerType: z.union([z.literal(1), z.literal(2)]).optional(),
});

export const updateProductSchema = z.object({
  name: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  ratingSpec: z.string().optional(),
  capacityKva: z.number().optional(),
  warrantyMonths: z.number().int().optional(),
  shape: z.enum(["cylinder", "triangle", "rectangle"]).optional(),
  dimensions: z.string().optional(),
  weightKg: z.number().optional(),
  silencerType: z.union([z.literal(1), z.literal(2)]).optional(),
});

export const upsertCustomerProductPriceSchema = z.object({
  customerId: z.string().min(1),
  productId: z.string().min(1),
  price: z.number().nonnegative(),
});

export const upsertCustomerSavedItemPriceSchema = z.object({
  customerId: z.string().min(1),
  savedItemId: z.string().min(1),
  price: z.number().nonnegative(),
});

export const createSavedLineItemSchema = z.object({
  name: z.string().min(1),
  hsnCode: z.string().optional(),
  standardPrice: z.number().nonnegative(),
  taxRatePct: z.number().nonnegative().optional(),
});

export const updateSavedLineItemSchema = z.object({
  name: z.string().min(1).optional(),
  hsnCode: z.string().optional(),
  standardPrice: z.number().nonnegative().optional(),
  taxRatePct: z.number().nonnegative().optional(),
  active: z.boolean().optional(),
});

/** Staff inviting a vendor user (POST /vendors/:id/users). */
export const createVendorUserSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: normalizedEmail,
  title: z.string().trim().max(80).optional(),
  /** Optional mobile for WhatsApp sign-in; the API normalises and validates it. */
  phone: z.string().trim().max(40).optional(),
});

export const vendorUserPhoneSchema = z.object({ phone: z.string().trim().max(40).nullable() }).strict();

/** vendor.zanf.org: a vendor moves its own job forward. */
export const vendorJobStatusSchema = z.object({
  status: z.enum(["in_progress", "completed"]),
  note: z.string().trim().max(2000).optional(),
});

export const vendorJobNoteSchema = z.object({
  note: z.string().trim().min(1).max(2000),
});

// ---------- Vendor portal: requests for quote ----------
const rfqFields = {
  title: z.string().trim().min(1).max(200),
  scope: z.string().trim().min(1).max(8000),
  /** Quote deadline: an instant (the UI collects India date and time). */
  dueAt: z.string().datetime({ offset: true }),
  siteIds: z.array(z.string().min(1)).max(50),
  vendorIds: z.array(z.string().min(1)).max(50),
};

export const createRfqSchema = z.object({ ...rfqFields, siteIds: rfqFields.siteIds.default([]), vendorIds: rfqFields.vendorIds.default([]) });
export const updateRfqSchema = z.object(rfqFields).partial();
export const extendRfqSchema = z.object({ dueAt: rfqFields.dueAt });
export const cancelRfqSchema = z.object({ reason: z.string().trim().max(500).optional() });
export const awardRfqSchema = z.object({
  quoteId: z.string().min(1),
  createJob: z
    .object({
      siteId: z.string().min(1),
      title: z.string().trim().min(1).max(200),
      dueDate: z.string().datetime({ offset: true }).optional(),
      taskType: z.string().min(1).max(60).default("installation"),
    })
    .optional(),
});

export const vendorQuoteSchema = z.object({
  /** Rupees, excluding GST. */
  amount: z.number().positive().max(9_999_999_999),
  gstPercent: z.number().min(0).max(100).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  validUntil: z.string().datetime({ offset: true }).nullable().optional(),
  leadTimeDays: z.number().int().min(0).max(3650).nullable().optional(),
  fileIds: z.array(z.string().min(1)).max(10).default([]),
});
export const declineRfqSchema = z.object({ reason: z.string().trim().max(500).optional() });

export const registerVendorSchema = z.object({
  name: z.string().min(1),
  contactName: z.string().min(1),
  // Email is the vendor contact's login once approved, so it must be unique + valid.
  contactEmail: z.string().email(),
  contactPhone: z.string().optional(),
  address: z.string().optional(),
});

/** Optional: move this vendor's currently-assigned sites to another approved vendor before
 * archiving, so ongoing erection work doesn't stall. Omit to leave sites pointed at the
 * archived vendor (fine for work that's already finished). */
export const archiveVendorSchema = z.object({
  reassignSitesToVendorId: z.string().optional(),
});

/** Assign (or clear) the external vendor responsible for a site, and optionally its engineer. */
export const assignSiteVendorSchema = z.object({
  vendorId: z.string().nullable(),
  assignedEngineerId: z.string().nullable().optional(),
});

// ---------------------------------------------------------------------------
// Finance module schemas (see docs/FINANCE_MODULE_PLAN.md)
// Totals are always derived server-side; clients send line items only.
// ---------------------------------------------------------------------------

export const lineItemSchema = z.object({
  productId: z.string().optional(),
  description: z.string().min(1).max(500),
  hsnCode: z.string().min(1, "HSN/SAC code is required").max(20),
  quantity: z.number().positive("Quantity must be > 0"),
  unitPrice: z.number().nonnegative("Unit price cannot be negative"),
  discountPct: z.number().min(0).max(100).default(0),
  taxRatePct: z.number().min(0).max(28).default(18),
});

export const quotationCreateSchema = z.object({
  customerId: z.string().min(1),
  issueDate: z.string().datetime().optional(),
  validUntil: z.string().datetime().optional(),
  placeOfSupply: z.string().max(100).optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  lineItems: z.array(lineItemSchema).min(1, "At least one line item is required"),
});

export const quotationUpdateSchema = quotationCreateSchema.partial().extend({
  lineItems: z.array(lineItemSchema).min(1).optional(),
});

export const quotationStatusSchema = z.object({
  status: z.enum(["sent", "accepted", "rejected", "expired"]),
});

export const createInvoiceFromQuotationSchema = z.object({
  docType: z.enum(["proforma", "tax_invoice"]),
});

export const invoiceCreateSchema = z.object({
  docType: z.enum(["proforma", "tax_invoice"]),
  customerId: z.string().min(1),
  orderId: z.string().optional(),
  quotationId: z.string().optional(),
  issueDate: z.string().datetime().optional(),
  dueDate: z.string().datetime().optional(),
  placeOfSupply: z.string().max(100).optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  lineItems: z.array(lineItemSchema).min(1, "At least one line item is required"),
});

export const invoiceUpdateSchema = invoiceCreateSchema.partial().extend({
  lineItems: z.array(lineItemSchema).min(1).optional(),
});

export const invoiceCancelSchema = z.object({
  reason: z.string().min(1).max(500),
});

export const creditNoteCreateSchema = z.object({
  invoiceId: z.string().min(1),
  reason: z.enum(["return", "rate_difference", "deficiency", "post_sale_discount", "other"]),
  issueDate: z.string().datetime().optional(),
  notes: z.string().max(2000).optional(),
  lineItems: z.array(lineItemSchema).min(1, "At least one line item is required"),
});

export const creditNoteUpdateSchema = creditNoteCreateSchema.partial().extend({
  lineItems: z.array(lineItemSchema).min(1).optional(),
});

export const creditNoteCancelSchema = z.object({
  reason: z.string().min(1).max(500),
});

export const debitNoteCreateSchema = z.object({
  supplierId: z.string().min(1),
  billId: z.string().optional(),
  noteNumber: z.string().min(1).max(100),
  reason: z.string().min(1).max(500),
  noteDate: z.string().datetime().optional(),
  amount: z.number().positive("Amount must be > 0"),
  notes: z.string().max(1000).optional(),
});

export const debitNoteUpdateSchema = debitNoteCreateSchema.partial();

export const paymentCreateSchema = z.object({
  amount: z.number().positive("Amount must be > 0"),
  method: z.enum(["bank_transfer", "upi", "cheque", "cash", "tds", "other"]),
  reference: z.string().max(200).optional(),
  receivedDate: z.string().datetime().optional(),
  notes: z.string().max(1000).optional(),
  tdsAmount: z.number().nonnegative().optional(),
  tdsCertificateRef: z.string().max(200).optional(),
});

export const paymentUpdateSchema = paymentCreateSchema.partial();

/// A payment recorded against a customer directly (not sugared onto one invoice) -
/// the general Phase C entry point: allocate the CASH amount across zero or more
/// invoices, with any remainder sitting as an unallocated advance. Each allocation's
/// `amount` is the cash portion sent to that invoice; the payment's tdsAmount is added
/// on top, pro-rated across allocations by their share of `amount`, when computing how
/// much of each invoice's value this settles (see services/settlement.ts) - so
/// allocations must sum to at most the cash `amount`, never amount + tdsAmount.
export const paymentAllocationInputSchema = z.object({
  invoiceId: z.string().min(1),
  amount: z.number().positive("Allocation amount must be > 0"),
});

export const paymentReceivedCreateSchema = z
  .object({
    customerId: z.string().min(1),
    amount: z.number().positive("Amount must be > 0"),
    tdsAmount: z.number().nonnegative().default(0),
    tdsCertificateRef: z.string().max(200).optional(),
    method: z.enum(["bank_transfer", "upi", "cheque", "cash", "other"]),
    reference: z.string().max(200).optional(),
    receivedDate: z.string().datetime().optional(),
    notes: z.string().max(1000).optional(),
    allocations: z.array(paymentAllocationInputSchema).default([]),
  })
  .refine((d) => d.allocations.reduce((s, a) => s + a.amount, 0) <= d.amount + 0.01, {
    message: "Allocations cannot exceed the cash amount received",
    path: ["allocations"],
  })
  .refine((d) => d.allocations.length > 0 || d.tdsAmount === 0, {
    message: "TDS must be tied to at least one invoice allocation",
    path: ["tdsAmount"],
  });

export const paymentAllocationCreateSchema = z.object({
  invoiceId: z.string().min(1),
  amount: z.number().positive("Allocation amount must be > 0"),
});

/** Optional free-text field that also accepts null / "" (the forms send "" for a cleared input;
 * routes normalise "" to null so an edit can actually clear a value). */
const optText = (max: number) => z.string().trim().max(max).nullable().optional();

export const supplierCreateSchema = z.object({
  name: z.string().trim().min(1, "Supplier name is required").max(200),
  gstin: optText(20),
  pan: optText(20),
  state: optText(100),
  /** Address line 1 (street / building). Kept as `address` for backward compatibility. */
  address: optText(1000),
  addressLine2: optText(500),
  city: optText(100),
  pincode: z
    .string()
    .trim()
    .max(10)
    .refine((v) => v === "" || /^\d{6}$/.test(v.replace(/\s+/g, "")), "PIN code must be 6 digits")
    .nullable()
    .optional(),
  contactName: optText(200),
  contactEmail: z.union([z.string().trim().email(), z.literal("")]).nullable().optional(),
  contactPhone: optText(30),
  openingBalance: z.number().optional(),
  openingBalanceDate: z.string().optional(),
});

export const supplierUpdateSchema = supplierCreateSchema.partial().extend({
  isActive: z.boolean().optional(),
});

/** PO header fields added 2026-09-28 (vendor quotation ref, ship-to, place of supply, payment
 * terms). All optional so older clients and the agent keep working. */
const purchaseOrderHeaderFields = {
  vendorQuoteRef: optText(100),
  vendorQuoteDate: z.string().datetime().nullable().optional(),
  shipToAddress: optText(1000),
  placeOfSupply: optText(100),
  paymentTerms: optText(1000),
};

export const purchaseOrderCreateSchema = z.object({
  supplierId: z.string().min(1),
  orderId: z.string().optional(),
  siteId: z.string().optional(),
  orderDate: z.string().datetime().optional(),
  expectedDate: z.string().datetime().optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  ...purchaseOrderHeaderFields,
  lineItems: z.array(lineItemSchema).min(1, "At least one line item is required"),
});

export const purchaseOrderUpdateSchema = purchaseOrderCreateSchema.partial().extend({
  lineItems: z.array(lineItemSchema).min(1).optional(),
});

export const purchaseOrderStatusSchema = z.object({
  status: z.enum(["issued", "partially_received", "received", "cancelled", "closed"]),
});

/** Line item on a vendor invoice - same shape as PurchaseOrderLineItem's schema, no discount. */
export const billLineItemSchema = z.object({
  description: z.string().min(1).max(500),
  hsnCode: z.string().max(20).optional(),
  quantity: z.number().positive("Quantity must be > 0"),
  unitPrice: z.number().nonnegative("Unit price cannot be negative"),
  taxRatePct: z.number().min(0).max(28).default(18),
});

/** A single allocation row: at least one of siteId/orderId/invoiceId is required (checked in
 * the refine below); the API additionally validates FK existence and the sum-vs-total rule. */
export const billAllocationSchema = z
  .object({
    siteId: z.string().optional(),
    orderId: z.string().optional(),
    invoiceId: z.string().optional(),
    amount: z.number().positive("Allocation amount must be > 0"),
    notes: z.string().max(1000).optional(),
  })
  .refine((a) => !!(a.siteId || a.orderId || a.invoiceId), {
    message: "Each allocation needs at least one of site, order, or linked invoice",
  });

export const billCreateSchema = z.object({
  billNumber: z.string().min(1).max(100),
  supplierId: z.string().min(1),
  purchaseOrderId: z.string().optional(),
  sourceType: z.enum(["printed", "handwritten", "digital"]).optional(),
  attachmentUrl: z.string().max(6_000_000).optional(),
  attachmentMimeType: z.string().max(100).optional(),
  extractionRaw: z.unknown().optional(),
  billDate: z.string().datetime(),
  dueDate: z.string().datetime().optional(),
  notes: z.string().max(2000).optional(),
  lineItems: z.array(billLineItemSchema).min(1, "At least one line item is required"),
  allocations: z.array(billAllocationSchema).optional(),
});

export const billUpdateSchema = z.object({
  billNumber: z.string().min(1).max(100).optional(),
  supplierId: z.string().min(1).optional(),
  purchaseOrderId: z.string().nullable().optional(),
  sourceType: z.enum(["printed", "handwritten", "digital"]).optional(),
  attachmentUrl: z.string().max(6_000_000).optional(),
  attachmentMimeType: z.string().max(100).optional(),
  billDate: z.string().datetime().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  lineItems: z.array(billLineItemSchema).min(1).optional(),
  allocations: z.array(billAllocationSchema).optional(),
});

export const billRejectSchema = z.object({
  reason: z.string().min(1).max(1000),
});

/** POST /bills/:id/delete - only for a rejected vendor invoice; the reason goes to the audit log. */
export const billDeleteSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
});

/** POST /bills/extract request: the raw uploaded file, base64-encoded. */
export const billExtractRequestSchema = z.object({
  fileDataUrl: z.string().min(1),
  mimeType: z.string().min(1),
});

export const customerPurchaseOrderLineItemSchema = z.object({
  description: z.string().min(1).max(500),
  hsnCode: z.string().max(20).optional(),
  quantity: z.number().positive("Quantity must be > 0"),
  unitPrice: z.number().nonnegative("Unit price cannot be negative"),
  taxRatePct: z.number().min(0).max(28).default(18),
});

export const customerPurchaseOrderCreateSchema = z.object({
  poNumber: z.string().min(1).max(100),
  poDate: z.string().datetime(),
  customerId: z.string().min(1),
  orderId: z.string().optional(),
  invoiceId: z.string().optional(),
  placeOfSupply: z.string().max(100).optional(),
  workLocation: z.string().max(200).optional(),
  scopeOfWork: z.string().max(1000).optional(),
  paymentDueDate: z.string().datetime().optional(),
  customerRefCode: z.string().max(100).optional(),
  notes: z.string().max(2000).optional(),
  sourceType: z.enum(["printed", "handwritten", "digital"]).optional(),
  attachmentUrl: z.string().max(6_000_000).optional(),
  attachmentMimeType: z.string().max(100).optional(),
  extractionRaw: z.unknown().optional(),
  lineItems: z.array(customerPurchaseOrderLineItemSchema).min(1, "At least one line item is required"),
});

export const customerPurchaseOrderUpdateSchema = z.object({
  poNumber: z.string().min(1).max(100).optional(),
  poDate: z.string().datetime().optional(),
  customerId: z.string().min(1).optional(),
  orderId: z.string().nullable().optional(),
  invoiceId: z.string().nullable().optional(),
  placeOfSupply: z.string().max(100).nullable().optional(),
  workLocation: z.string().max(200).nullable().optional(),
  scopeOfWork: z.string().max(1000).nullable().optional(),
  paymentDueDate: z.string().datetime().nullable().optional(),
  customerRefCode: z.string().max(100).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  sourceType: z.enum(["printed", "handwritten", "digital"]).optional(),
  attachmentUrl: z.string().max(6_000_000).optional(),
  attachmentMimeType: z.string().max(100).optional(),
  lineItems: z.array(customerPurchaseOrderLineItemSchema).min(1).optional(),
  status: z.enum(["open", "invoiced", "cancelled"]).optional(),
});

/** POST /customer-purchase-orders/extract request: the raw uploaded file, base64-encoded. */
export const customerPurchaseOrderExtractRequestSchema = z.object({
  fileDataUrl: z.string().min(1),
  mimeType: z.string().min(1),
});

/** Max supporting documents on one vendor payment. */
export const PAYMENT_MADE_MAX_ATTACHMENTS = 5;

/** One supporting document (bank advice, cheque scan, TDS certificate) for a vendor payment -
 * a base64 data-URL, same convention and cap as Bill.attachmentUrl (images downscaled client-side). */
export const paymentMadeAttachmentInputSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().regex(/^(image\/[a-z0-9.+-]+|application\/pdf)$/i, "Only images or PDFs can be attached"),
  dataUrl: z.string().startsWith("data:").max(6_000_000),
});

/** amount = cash paid; tdsAmount = TDS we withheld (mirrors paymentReceivedCreateSchema). Both
 * settle the bill: bill balance = total - sum(amount + tdsAmount). */
export const paymentMadeCreateSchema = z.object({
  billId: z.string().optional(),
  amount: z.number().positive("Amount must be > 0"),
  tdsAmount: z.number().nonnegative().optional(),
  tdsCertificateRef: z.string().max(200).optional(),
  method: z.enum(["bank_transfer", "upi", "cheque", "cash", "other"]),
  reference: z.string().max(200).optional(),
  paidDate: z.string().datetime().optional(),
  notes: z.string().max(1000).optional(),
  attachments: z.array(paymentMadeAttachmentInputSchema).max(PAYMENT_MADE_MAX_ATTACHMENTS).optional(),
});

/** PATCH /bills/payments/:id - edit a recorded vendor payment. The cash amount, supplier and
 * bill are not editable here (they drive bill settlement and advance splitting); TDS is, and
 * is re-validated against the bill. null clears an optional text field. */
export const paymentMadeUpdateSchema = z.object({
  method: z.enum(["bank_transfer", "upi", "cheque", "cash", "other"]).optional(),
  reference: z.string().max(200).nullable().optional(),
  paidDate: z.string().datetime().optional(),
  notes: z.string().max(1000).nullable().optional(),
  tdsAmount: z.number().nonnegative().optional(),
  tdsCertificateRef: z.string().max(200).nullable().optional(),
  attachments: z.array(paymentMadeAttachmentInputSchema).max(PAYMENT_MADE_MAX_ATTACHMENTS).optional(),
  removeAttachmentIds: z.array(z.string().min(1)).optional(),
});

/**
 * The general vendor-payment endpoint (mirrors paymentReceivedCreateSchema): supplierId is
 * required (unlike paymentMadeCreateSchema, whose supplier is implied by the bill it's
 * nested under at POST /bills/:id/payments) and billId is optional - omit it entirely to
 * record a pure advance, or pass it with an amount larger than the bill's outstanding
 * balance and the server splits the excess into an advance automatically.
 *
 * orderIds is an optional list of Order IDs the payment is earmarked for (e.g. an advance
 * paid to a vendor for work on one or more specific orders). Purely a discovery aid - it
 * does not restrict which bill the advance can later be applied to - so the admin can spot
 * the right advance later by matching order tags against a bill's own order allocation.
 */
export const paymentMadeGeneralCreateSchema = paymentMadeCreateSchema
  .extend({
    supplierId: z.string().min(1),
    orderIds: z.array(z.string().min(1)).optional(),
  })
  .refine((d) => !!d.billId || !d.tdsAmount, {
    message: "TDS must be tied to a bill - an advance carries no TDS",
    path: ["tdsAmount"],
  });

/** POST /bills/:id/apply-advance: apply part or all of an existing unallocated PaymentMade
 * (billId still null) to this bill. */
export const advanceApplicationCreateSchema = z.object({
  paymentId: z.string().min(1),
  amount: z.number().positive("Amount must be > 0"),
});

export const expenseCreateSchema = z.object({
  categoryId: z.string().min(1),
  description: z.string().min(1).max(500),
  amount: z.number().positive("Amount must be > 0"),
  expenseDate: z.string().datetime(),
  method: z.enum(["bank_transfer", "upi", "cheque", "cash", "other"]),
  // Nullable (not just optional) so the edit form can explicitly clear a previously-set site
  // via "No site / overhead" - undefined = "leave unchanged" on update, null = "clear it".
  siteId: z.string().nullable().optional(),
  receiptUrl: z.string().max(5000).optional(),
});

export const expenseUpdateSchema = expenseCreateSchema.partial();

export const settingsCompanyUpdateSchema = z.object({
  legalName: z.string().max(200).optional(),
  address: z.string().max(1000).optional(),
  state: z.string().max(100).optional(),
  gstin: z.string().max(20).optional(),
  pan: z.string().max(20).optional(),
  bankName: z.string().max(200).optional(),
  bankAccountNumber: z.string().max(50).optional(),
  bankIfsc: z.string().max(20).optional(),
  bankBranch: z.string().max(200).optional(),
  invoiceTerms: z.string().max(2000).optional(),
  quotationTerms: z.string().max(2000).optional(),
  defaultTaxRatePct: z.number().min(0).max(28).optional(),
});

export const backupMethodSchema = z.enum(["FULL", "INCREMENTAL"]);

export const backupRunSchema = z.object({
  method: backupMethodSchema,
});

export const backupSettingsUpdateSchema = z.object({
  scheduleEnabled: z.boolean().optional(),
  scheduleDayOfWeek: z.number().int().min(0).max(6).optional(),
  scheduleHour: z.number().int().min(0).max(23).optional(),
  scheduleMinute: z.number().int().min(0).max(59).optional(),
  method: backupMethodSchema.optional(),
});
