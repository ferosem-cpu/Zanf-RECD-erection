/**
 * Stages, statuses, roles, channels, and checkpoints all live as rows in the
 * database (see apps/api/prisma/schema.prisma + seed.ts) so new ones can be
 * added later without a code change. The keys below are the subset that
 * application logic itself needs to branch on - they must match the `key`
 * column of the corresponding seeded row exactly.
 */

export const SITC_PHASE = {
  SUPPLY: "SUPPLY",
  INSTALLATION: "INSTALLATION",
  TESTING: "TESTING",
  COMMISSIONING: "COMMISSIONING",
} as const;
export type SitcPhase = (typeof SITC_PHASE)[keyof typeof SITC_PHASE];

export const STAGE_KEY = {
  ORDER_RECEIVED: "order_received",
  DISPATCHED: "dispatched",
  DELIVERED_UNLOADING: "delivered_unloading",
  MEASURING: "measuring",
  MEASUREMENT_DONE: "measurement_done",
  STRUCTURE_BUILDING: "structure_building",
  STRUCTURE_COMPLETED: "structure_completed",
  INSTALLING: "installing",
  TESTING: "testing",
  COMMISSIONING: "commissioning",
  COMMISSIONED: "commissioned",
  CUSTOMER_SIGNOFF: "customer_signoff",
} as const;
export type StageKey = (typeof STAGE_KEY)[keyof typeof STAGE_KEY];

export const STATUS_OPTION_KEY = {
  PENDING: "pending",
  POSTPONE_TO_TOMORROW: "postpone_to_tomorrow",
  MATERIAL_NOT_ARRIVED: "material_not_arrived",
  AWAITING_SCAFFOLDING_MATERIALS: "awaiting_scaffolding_materials",
  DONE: "done",
} as const;
export type StatusOptionKey = (typeof STATUS_OPTION_KEY)[keyof typeof STATUS_OPTION_KEY];

/** The status that carries a date ("Postpone to"). Key kept from the old "Postpone to tomorrow" wording. */
export const POSTPONE_STATUS_KEY = STATUS_OPTION_KEY.POSTPONE_TO_TOMORROW;

/** "Postpone to" + its date reads "Postpone to 12 Dec 2026"; every other status is just its label. */
export function statusDisplayLabel(label: string, postponedTo?: string | Date | null): string {
  if (!postponedTo) return label;
  const d = typeof postponedTo === "string" ? new Date(postponedTo.slice(0, 10) + "T00:00:00Z") : postponedTo;
  if (Number.isNaN(d.getTime())) return label;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${label} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Tomorrow's date in India (YYYY-MM-DD) - the default when "Postpone to" is chosen without a date. */
export function tomorrowInIndia(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 5.5 * 3600_000 + 24 * 3600_000);
  return ist.toISOString().slice(0, 10);
}

/** Today's date in India (YYYY-MM-DD). */
export function todayInIndia(now: Date = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

export const PHOTO_CHECKPOINT_KEY = {
  BEFORE_INSTALLATION: "before_installation",
  MEASURING: "measuring",
  AFTER_INSTALLATION: "after_installation",
} as const;
export type PhotoCheckpointKey = (typeof PHOTO_CHECKPOINT_KEY)[keyof typeof PHOTO_CHECKPOINT_KEY];

export const ROLE_KEY = {
  SUPER_ADMIN: "super_admin",
  OWNER_ADMIN: "owner_admin",
  MANAGEMENT: "management",
  SALES: "sales",
  OPERATIONS_PM: "operations_pm",
  ERECTION_ENGINEER: "erection_engineer",
  COMMISSIONING_ENGINEER: "commissioning_engineer",
  SERVICE_TEAM: "service_team",
  FINANCE: "finance",
  CUSTOMER: "customer",
} as const;
export type RoleKey = (typeof ROLE_KEY)[keyof typeof ROLE_KEY];

/** WhatsApp agent group per role: the ONE source for the API policy and the admin Settings screen.
 * A role not listed here has no WhatsApp access. "customer" also requires a customerId on the user. */
export const WHATSAPP_ROLE_GROUP = {
  super_admin: "admin",
  owner_admin: "admin",
  management: "admin",
  finance: "finance",
  sales: "sales",
  operations_pm: "ops",
  erection_engineer: "engineer",
  commissioning_engineer: "engineer",
  service_team: "engineer",
  customer: "customer",
} as const satisfies Record<string, string>;
export type WhatsappGroup = (typeof WHATSAPP_ROLE_GROUP)[keyof typeof WHATSAPP_ROLE_GROUP];

export const NOTIFICATION_CHANNEL = {
  IN_APP: "in_app",
  EMAIL: "email",
  SMS: "sms",
  WHATSAPP: "whatsapp",
  TELEGRAM: "telegram",
} as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNEL)[keyof typeof NOTIFICATION_CHANNEL];

/** Channels with a real provider wired up in Phase 1; the rest are stubs that log to NotificationLog. */
export const LIVE_NOTIFICATION_CHANNELS: NotificationChannel[] = [
  NOTIFICATION_CHANNEL.IN_APP,
  NOTIFICATION_CHANNEL.EMAIL,
];

export const PENDING_ACTION_CATEGORY = {
  CUSTOMER_APPROVAL: "customer_approval",
  MATERIAL_SHORTAGE: "material_shortage",
  CUSTOMER_SIGNOFF_PENDING: "customer_signoff_pending",
} as const;
export type PendingActionCategory =
  (typeof PENDING_ACTION_CATEGORY)[keyof typeof PENDING_ACTION_CATEGORY];

/** Seeded rows, not exhaustive - see seed.ts. These are the keys application code branches on. */
export const DOCUMENT_REQUIREMENT_TYPE_KEY = {
  POLICE_VERIFICATION: "police_verification",
  ESIC: "esic",
  INSURANCE: "insurance",
  PPE_KITS: "ppe_kits",
} as const;
export type DocumentRequirementTypeKey =
  (typeof DOCUMENT_REQUIREMENT_TYPE_KEY)[keyof typeof DOCUMENT_REQUIREMENT_TYPE_KEY];

export const DOCUMENT_REQUIREMENT_STATUS = {
  NOT_SUBMITTED: "not_submitted",
  SUBMITTED: "submitted",
  VERIFIED: "verified",
} as const;
export type DocumentRequirementStatus =
  (typeof DOCUMENT_REQUIREMENT_STATUS)[keyof typeof DOCUMENT_REQUIREMENT_STATUS];

export const RECD_DELIVERY_STATUS = {
  PENDING: "pending",
  IN_TRANSIT: "in_transit",
  DELIVERED: "delivered",
} as const;
export type RecdDeliveryStatus = (typeof RECD_DELIVERY_STATUS)[keyof typeof RECD_DELIVERY_STATUS];

export const EXHAUST_HOOKUP_TYPE = {
  REPLACE_EXISTING_SILENCER: "replace_existing_silencer",
  ADD_AFTER_EXISTING_EXHAUST: "add_after_existing_exhaust",
} as const;
export type ExhaustHookupType =
  (typeof EXHAUST_HOOKUP_TYPE)[keyof typeof EXHAUST_HOOKUP_TYPE];

export const COMPLAINT_STATUS = {
  OPEN: "open",
  ACKNOWLEDGED: "acknowledged",
  ASSIGNED: "assigned",
  IN_PROGRESS: "in_progress",
  WAITING_FOR_CUSTOMER: "waiting_for_customer",
  WAITING_FOR_PART: "waiting_for_part",
  ESCALATED: "escalated",
  RESOLVED: "resolved",
  CLOSED: "closed",
} as const;
export type ComplaintStatus = (typeof COMPLAINT_STATUS)[keyof typeof COMPLAINT_STATUS];

export const COMPLAINT_CATEGORY = {
  ERECTION_COMMISSIONING: "erection_commissioning",
  DELIVERY_DELAY: "delivery_delay",
  NON_PERFORMANCE: "non_performance",
} as const;
export type ComplaintCategory = (typeof COMPLAINT_CATEGORY)[keyof typeof COMPLAINT_CATEGORY];

export const PRODUCT_SHAPE = {
  CYLINDER: "cylinder",
  TRIANGLE: "triangle",
  RECTANGLE: "rectangle",
} as const;
export type ProductShape = (typeof PRODUCT_SHAPE)[keyof typeof PRODUCT_SHAPE];

export const VENDOR_STATUS = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  /** Was approved and doing real work, now deactivated (e.g. malpractice) - unlike REJECTED
   * (never accepted), an archived vendor's history (sites, complaints, work orders) stays
   * fully intact and attributed to it; it just drops out of every active selection (new site
   * assignment, new engineer login, OTP eligibility). */
  ARCHIVED: "archived",
} as const;
export type VendorStatus = (typeof VENDOR_STATUS)[keyof typeof VENDOR_STATUS];

// ---------------------------------------------------------------------------
// Finance module (see docs/FINANCE_MODULE_PLAN.md)
// ---------------------------------------------------------------------------

export const PERMISSION_KEY_FINANCE = {
  MANAGE_QUOTATIONS: "manage_quotations",
  MANAGE_INVOICES: "manage_invoices",
  RECORD_PAYMENTS: "record_payments",
  MANAGE_PURCHASE_ORDERS: "manage_purchase_orders",
  MANAGE_EXPENSES: "manage_expenses",
  VIEW_FINANCE_DASHBOARD: "view_finance_dashboard",
  /** Upload/capture a vendor invoice (any payee) - does not permit verify/approve. */
  RECORD_VENDOR_INVOICE: "record_vendor_invoice",
  /** Verify, approve, or reject a vendor invoice - Finance/Management/Super Admin only. */
  APPROVE_VENDOR_INVOICE: "approve_vendor_invoice",
  /** Party ledger statements (customer/supplier running balance), TDS report, GST exports. */
  VIEW_LEDGERS: "view_ledgers",
  /** Create/issue/cancel Credit Notes and Debit Notes. */
  MANAGE_CREDIT_NOTES: "manage_credit_notes",
} as const;

/** Merge finance permission keys into PERMISSION_KEY so they seed + type-check everywhere. */
export const PERMISSION_KEY = {
  VIEW_SITE_STATUS: "view_site_status",
  CHANGE_SITE_STATUS: "change_site_status",
  VIEW_DASHBOARD: "view_dashboard",
  VIEW_COMPLAINTS_OVERVIEW: "view_complaints_overview",
  MANAGE_COMPLAINTS: "manage_complaints",
  RAISE_COMPLAINT: "raise_complaint",
  MANAGE_ORDERS: "manage_orders",
  /** Read-only: list/search orders and see commercially-sensitive fields (order value) without
   * the ability to create/edit/delete an order - e.g. Finance, who need to see order value
   * while searching orders but shouldn't get MANAGE_ORDERS' create/edit/delete powers. Anyone
   * with MANAGE_ORDERS already implies this. */
  VIEW_ORDERS: "view_orders",
  MANAGE_USERS: "manage_users",
  RESOLVE_PENDING_ACTION: "resolve_pending_action",
  MANAGE_SETTINGS: "manage_settings",
  /** Act on complaints assigned to you (field engineers resolving their own tickets). */
  ACT_ASSIGNED_COMPLAINTS: "act_assigned_complaints",
  /** Review, approve/reject vendor registrations and assign vendors to sites. */
  MANAGE_VENDORS: "manage_vendors",
  /** Create/assign/edit work orders (dispatch tasks to field crews). */
  MANAGE_WORK_ORDERS: "manage_work_orders",
  /** Act on work orders assigned to you (field engineers updating status/completing their own). */
  ACT_ASSIGNED_WORK_ORDERS: "act_assigned_work_orders",
  /** Customer self-service: submit a new order request via the Customer Portal. Distinct from
   * MANAGE_ORDERS (staff order management) - a customer with only this key can create their
   * own order (no price, pending Sales review) but can't list/edit/delete anyone's orders. */
  PLACE_ORDER: "place_order",
  /** Use vendor.zanf.org (the /vendor/* API). Only meaningful together with User.vendorId. */
  USE_VENDOR_PORTAL: "use_vendor_portal",
  /** Create RFQs, compare and award vendor quotes. */
  MANAGE_RFQS: "manage_rfqs",
  ...PERMISSION_KEY_FINANCE,
} as const;
export type PermissionKey = (typeof PERMISSION_KEY)[keyof typeof PERMISSION_KEY];

export const WORK_ORDER_STATUS = {
  DRAFT: "draft",
  ASSIGNED: "assigned",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
} as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUS)[keyof typeof WORK_ORDER_STATUS];

export const WORK_ORDER_TASK_TYPE = {
  INSTALLATION: "installation",
  REPAIR: "repair",
  AMC_SERVICE: "amc_service",
  INSPECTION: "inspection",
  OTHER: "other",
} as const;
export type WorkOrderTaskType = (typeof WORK_ORDER_TASK_TYPE)[keyof typeof WORK_ORDER_TASK_TYPE];

export const QUOTATION_STATUS = {
  DRAFT: "draft",
  SENT: "sent",
  ACCEPTED: "accepted",
  REJECTED: "rejected",
  EXPIRED: "expired",
  CONVERTED: "converted",
} as const;
export type QuotationStatus = (typeof QUOTATION_STATUS)[keyof typeof QUOTATION_STATUS];

export const INVOICE_DOC_TYPE = {
  PROFORMA: "proforma",
  TAX_INVOICE: "tax_invoice",
} as const;
export type InvoiceDocType = (typeof INVOICE_DOC_TYPE)[keyof typeof INVOICE_DOC_TYPE];

export const INVOICE_STATUS = {
  DRAFT: "draft",
  ISSUED: "issued",
  PARTIALLY_PAID: "partially_paid",
  PAID: "paid",
  CANCELLED: "cancelled",
} as const;
export type InvoiceStatus = (typeof INVOICE_STATUS)[keyof typeof INVOICE_STATUS];

/** CreditNote.status - mirrors Invoice's draft/issued split. Draft has no accounting
 * effect; issued reduces the invoice's net outstanding; cancelled is a dead end (issue a
 * fresh one instead of un-cancelling, same convention as Invoice cancellation). */
export const CREDIT_NOTE_STATUS = {
  DRAFT: "draft",
  ISSUED: "issued",
  CANCELLED: "cancelled",
} as const;
export type CreditNoteStatus = (typeof CREDIT_NOTE_STATUS)[keyof typeof CREDIT_NOTE_STATUS];

/** Why a credit note was raised against an invoice - printed on the document, drives no
 * branching logic today but keeps GST-audit reasoning on file. */
export const CREDIT_NOTE_REASON = {
  RETURN: "return",
  RATE_DIFFERENCE: "rate_difference",
  DEFICIENCY: "deficiency",
  POST_SALE_DISCOUNT: "post_sale_discount",
  OTHER: "other",
} as const;
export type CreditNoteReason = (typeof CREDIT_NOTE_REASON)[keyof typeof CREDIT_NOTE_REASON];

export const PO_STATUS = {
  DRAFT: "draft",
  ISSUED: "issued",
  PARTIALLY_RECEIVED: "partially_received",
  RECEIVED: "received",
  CANCELLED: "cancelled",
  CLOSED: "closed",
} as const;
export type PoStatus = (typeof PO_STATUS)[keyof typeof PO_STATUS];

/** Default ship-to / delivery address for purchase orders (Zan-F's own premises). Pre-filled
 * on new POs and used as the fallback on the detail page / printout for legacy POs that were
 * created before PurchaseOrder.shipToAddress existed. */
export const DEFAULT_PO_SHIP_TO_ADDRESS = [
  "M/s Zan-F Power Systems",
  "Block 1 F2, Jain's Green Acres, Zamin Pallavaram",
  "Chennai, Tamil Nadu - 600 043",
  "Phone: 9500245599  |  Email: info@zanf.in",
  "GSTN: 33ACZPZ6285D1ZR",
].join("\n");

/** Default place of supply for purchase orders (goods are delivered to Chennai). */
export const DEFAULT_PO_PLACE_OF_SUPPLY = "Tamil Nadu";

/** Loose state comparison for GST (CGST+SGST vs IGST): case-, space- and punctuation-
 * insensitive, and ignores a trailing GST state code like "(33)", so "Tamil Nadu",
 * "tamil nadu" and "Tamil Nadu (33)" all match. Returns null for a blank value. */
export function normalizeStateForGst(state: string | null | undefined): string | null {
  if (!state) return null;
  const n = state.toLowerCase().replace(/\(\s*\d+\s*\)/g, "").replace(/[^a-z]/g, "");
  return n || null;
}

/** Vendor Invoice (Bill) workflow: uploaded -> verified -> approved -> (partially_paid ->
 * paid), plus rejected and cancelled as dead ends. Pre-workflow rows (created before this
 * feature existed) were migrated from the old "unpaid" status to "approved". */
export const BILL_STATUS = {
  UPLOADED: "uploaded",
  VERIFIED: "verified",
  APPROVED: "approved",
  REJECTED: "rejected",
  PARTIALLY_PAID: "partially_paid",
  PAID: "paid",
  CANCELLED: "cancelled",
  /** A REJECTED bill removed by an approver (POST /bills/:id/delete): kept for the audit trail
   * but hidden from lists, with its billNumber renamed so the original number can be re-used. */
  DELETED: "deleted",
} as const;
export type BillStatus = (typeof BILL_STATUS)[keyof typeof BILL_STATUS];

/** How a vendor invoice's source document was produced - drives AI-extraction confidence. */
export const BILL_SOURCE_TYPE = {
  PRINTED: "printed",
  HANDWRITTEN: "handwritten",
  DIGITAL: "digital",
} as const;
export type BillSourceType = (typeof BILL_SOURCE_TYPE)[keyof typeof BILL_SOURCE_TYPE];

/** BillAuditLog.action keys. */
export const BILL_AUDIT_ACTION = {
  CREATED: "created",
  EXTRACTED: "extracted",
  FIELD_EDITED: "field_edited",
  VERIFIED: "verified",
  APPROVED: "approved",
  REJECTED: "rejected",
  PAYMENT_RECORDED: "payment_recorded",
  /** A recorded vendor payment's TDS/details were edited (PATCH /bills/payments/:id). */
  PAYMENT_EDITED: "payment_edited",
  CANCELLED: "cancelled",
  ALLOCATION_CHANGED: "allocation_changed",
  DELETED: "deleted",
} as const;
export type BillAuditAction = (typeof BILL_AUDIT_ACTION)[keyof typeof BILL_AUDIT_ACTION];

/** CustomerPurchaseOrder.status - a PO a customer sends TO us, the mirror of PurchaseOrder.
 * "invoiced" just reflects invoiceId being set, not a workflow gate - recording/linking a
 * customer PO is always optional, never required to create or invoice an order. */
export const CUSTOMER_PO_STATUS = {
  OPEN: "open",
  INVOICED: "invoiced",
  CANCELLED: "cancelled",
} as const;
export type CustomerPoStatus = (typeof CUSTOMER_PO_STATUS)[keyof typeof CUSTOMER_PO_STATUS];

/** CustomerPurchaseOrderAuditLog.action keys. */
export const CUSTOMER_PO_AUDIT_ACTION = {
  CREATED: "created",
  EXTRACTED: "extracted",
  FIELD_EDITED: "field_edited",
  LINKED_TO_ORDER: "linked_to_order",
  LINKED_TO_INVOICE: "linked_to_invoice",
  CANCELLED: "cancelled",
} as const;
export type CustomerPoAuditAction = (typeof CUSTOMER_PO_AUDIT_ACTION)[keyof typeof CUSTOMER_PO_AUDIT_ACTION];

export const PAYMENT_METHOD = {
  BANK_TRANSFER: "bank_transfer",
  UPI: "upi",
  CHEQUE: "cheque",
  CASH: "cash",
  /** TDS withheld by the customer at the time of payment - a real settlement of the
   * receivable (the customer remits it to the government on the vendor's behalf, so it's
   * a tax credit, not lost revenue), tracked as a payment row so the invoice's paid/balance
   * math and status derivation work exactly like any other payment method. */
  TDS: "tds",
  OTHER: "other",
} as const;
export type PaymentMethod = (typeof PAYMENT_METHOD)[keyof typeof PAYMENT_METHOD];

/** Sequence keys for DocumentSequence rows (one counter per fiscal year). */
export const FINANCE_DOC_TYPE = {
  QUOTATION: "quotation",
  PROFORMA: "proforma",
  TAX_INVOICE: "tax_invoice",
  PURCHASE_ORDER: "purchase_order",
  CREDIT_NOTE: "credit_note",
} as const;
export type FinanceDocType = (typeof FINANCE_DOC_TYPE)[keyof typeof FINANCE_DOC_TYPE];

/** Seeded expense category keys (data-not-code). */
export const EXPENSE_CATEGORY_KEY = {
  MATERIAL: "material",
  TRANSPORT: "transport",
  SITE_LABOUR: "site_labour",
  TRAVEL: "travel",
  OFFICE: "office",
  MISC: "misc",
} as const;
export type ExpenseCategoryKey = (typeof EXPENSE_CATEGORY_KEY)[keyof typeof EXPENSE_CATEGORY_KEY];

/** Vendor portal: request-for-quote lifecycle. */
export const RFQ_STATUS = {
  DRAFT: "draft",
  SENT: "sent",
  CLOSED: "closed",
  AWARDED: "awarded",
  CANCELLED: "cancelled",
} as const;

export const QUOTE_STATUS = {
  SUBMITTED: "submitted",
  WITHDRAWN: "withdrawn",
  AWARDED: "awarded",
  NOT_AWARDED: "not_awarded",
} as const;

export const VENDOR_FILE_KIND = {
  RFQ_DOC: "rfq_doc",
  QUOTE_DOC: "quote_doc",
  JOB_PHOTO: "job_photo",
  STATUS_PHOTO: "status_photo",
} as const;
