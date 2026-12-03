import type { WaIdent } from "./api";

export const WA_SENT_TEXT = "If that number is registered, a code is on its way on WhatsApp. It is valid for 10 minutes.";
export const WA_BAD_PHONE = "Enter your 10-digit mobile number.";
export const RESEND_SECONDS = 60;

/** Ten digits, with or without +91, 91 or a leading 0. The server decides what is really registered. */
export function phoneLooksValid(raw: string): boolean {
  if (!/^[+\d\s()-]+$/.test(raw.trim())) return false;
  const d = raw.replace(/\D/g, "");
  return d.length === 10 || (d.length === 11 && d.startsWith("0")) || (d.length === 12 && d.startsWith("91"));
}

export const waIdent = (by: "phone" | "email", phone: string, email: string): WaIdent =>
  by === "phone" ? { phone: phone.trim() } : { email: email.trim() };
