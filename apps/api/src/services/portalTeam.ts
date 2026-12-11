/** Pure helpers for the customer-managed team (/portal/team). The portal can only ever write a NON-NULL location: a main contact
 *  (customerLocationId = null, "customer admin") is never created, changed or removed from the portal; only staff do that. */
import { z } from "zod";
import { last10, looksLikeEmail, normaliseEmail, normalisePhone } from "./portalDomain";

export const MAX_TEAM_USERS = 100;

const name = z.string().trim().min(1, "Enter the name").max(120);
const email = z.string().trim().max(200).refine(looksLikeEmail, "Enter a valid e-mail");
/** "" on PATCH clears the mobile; on create it means "none". */
const phone = z.string().trim().max(40).refine((v) => v === "" || normalisePhone(v) !== null, "Enter a valid 10-digit mobile number");
/** Never nullable, never empty: the portal cannot create or promote a no-location (main contact) user. */
const locationId = z.string().min(1, "Choose a location").max(40);

export const createMemberSchema = z.object({ name, email, phone: phone.optional(), locationId }).strict();
export const patchMemberSchema = z.object({ name: name.optional(), email: email.optional(), phone: phone.optional(), locationId: locationId.optional() })
  .strict().refine((v) => Object.keys(v).length > 0, "Nothing to change");
export const emptyBodySchema = z.object({}).strict().optional();

export const cleanEmail = (v: string): string => normaliseEmail(v);
export const cleanPhone = (v: string | undefined): string | null => (v ? normalisePhone(v) : null);

export interface MemberRow {
  id: string; name: string; email: string | null; phone: string | null; isActive: boolean; customerLocationId: string | null;
  customerLocation?: { id: string; name: string } | null;
}
/** The ONLY shape returned to the browser (no createdById, role, customerId...). */
export function memberView(u: MemberRow, selfId: string) {
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone, active: u.isActive,
    location: u.customerLocationId && u.customerLocation ? { id: u.customerLocation.id, name: u.customerLocation.name } : null,
    main: !u.customerLocationId, you: u.id === selfId,
  };
}

type Db = { user: { findFirst(a: any): Promise<unknown>; findMany(a: any): Promise<Array<{ phone: string | null }>> } };
/** Case-insensitive, across ALL users (staff, vendor, customer). */
export async function emailTaken(db: Db, email: string, exceptId?: string): Promise<boolean> {
  return !!(await db.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } }));
}
/** Compared by last 10 digits (sign-in does the same, and refuses a number shared by two users). */
export async function phoneTaken(db: Db, normalised: string, exceptId?: string): Promise<boolean> {
  const tail = last10(normalised);
  const rows = await db.user.findMany({ where: { phone: { contains: tail.slice(-4) }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { phone: true } });
  return rows.some((r) => last10(r.phone ?? "") === tail);
}
export const isUniqueRace = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { code?: unknown }).code === "P2002";
