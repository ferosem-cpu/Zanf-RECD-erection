import { NextRequest, NextResponse } from "next/server";
import { buildCsp, SECURITY_HEADERS } from "./lib/csp";

export function middleware(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce, process.env.NEXT_PUBLIC_API_URL, process.env.NODE_ENV === "production");

  // Next reads the nonce for its own scripts from the request headers.
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);

  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.headers.set(name, value);
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
