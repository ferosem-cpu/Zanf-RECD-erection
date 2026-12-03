/** Content-Security-Policy of vendor.zanf.org (per-request nonce). XSS is the main risk: the token is in localStorage. */
export function apiOrigin(apiUrl: string | undefined): string {
  return new URL(apiUrl || "http://localhost:4000").origin;
}

export function buildCsp(nonce: string, apiUrl: string | undefined, isProd: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'` + (isProd ? "" : " 'unsafe-eval'"),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self' ${apiOrigin(apiUrl)}`,
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join("; ");
}

export const SECURITY_HEADERS: Record<string, string> = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
  // Voice status needs the microphone; photos need the camera.
  "permissions-policy": "microphone=(self), camera=(self), geolocation=()",
};
