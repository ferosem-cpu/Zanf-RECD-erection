/** The only way vendor-web talks to zan-app-api: bearer token from localStorage, never cookies, no server secrets. */
export const TOKEN_KEY = "zan_vendor_token";
export const VENDOR_ONLY_MESSAGE = "This sign-in is for vendor accounts.";

export class ApiError extends Error {
  /** `code` is the API's machine-readable reason, when it sends one (e.g. "stage_already_done"). */
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

export interface TokenStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** How a WhatsApp sign-in names the account: the registered mobile, or the account's e-mail. */
export type WaIdent = { phone: string } | { email: string };

export interface ClientDeps {
  baseUrl: string;
  fetch: typeof fetch;
  storage: () => TokenStore | null;
  /** A signed-in request was refused: the session is over. */
  onSessionEnd: () => void;
}

export interface RequestOptions {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is (a file or a voice recording). */
  raw?: Blob;
  contentType?: string;
}

/** Zod flatten() payloads become "field: message"; anything else is shown as it is. */
export function errorMessage(body: unknown, status: number): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string") return error;
  const flat = error as { formErrors?: string[]; fieldErrors?: Record<string, string[]> } | undefined;
  const parts = [...(flat?.formErrors ?? []), ...Object.entries(flat?.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v.join(", ")}`)];
  return parts.join("; ") || `Something went wrong (${status})`;
}

export function createClient(deps: ClientDeps) {
  const getToken = () => deps.storage()?.getItem(TOKEN_KEY) ?? null;
  const setToken = (token: string) => deps.storage()?.setItem(TOKEN_KEY, token);
  const clearToken = () => deps.storage()?.removeItem(TOKEN_KEY);

  async function send(path: string, options: RequestOptions): Promise<Response> {
    const token = getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let body: BodyInit | undefined;
    if (options.raw) {
      headers["Content-Type"] = options.contentType || "application/octet-stream";
      body = options.raw;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    let res: Response;
    try {
      res = await deps.fetch(deps.baseUrl + path, { method: options.method ?? "GET", headers, body, cache: "no-store" });
    } catch {
      throw new ApiError(0, "Could not reach the server. Check your connection and try again.");
    }
    if (!res.ok) {
      const payload = await res.json().catch(() => null);
      // A 401 on a request that carried a token ends the session. (A wrong sign-in code is also a 401, without one.)
      if (res.status === 401 && token) {
        clearToken();
        deps.onSessionEnd();
      }
      throw new ApiError(res.status, errorMessage(payload, res.status), (payload as { code?: string } | null)?.code);
    }
    return res;
  }

  async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const text = await (await send(path, options)).text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  const blob = async (path: string) => (await send(path, {})).blob();

  /** After a token is issued: only accounts of a vendor may stay signed in. */
  async function adoptSession(token: string): Promise<void> {
    setToken(token);
    try {
      await api("/vendor/me");
    } catch (err) {
      clearToken();
      if (err instanceof ApiError && err.status === 403) throw new ApiError(403, VENDOR_ONLY_MESSAGE);
      throw err;
    }
  }

  return {
    api,
    blob,
    getToken,
    signOut: clearToken,
    requestCode: (email: string) => api<{ ok: boolean }>("/auth/email-otp/request", { method: "POST", body: { email } }),
    async signInWithCode(email: string, code: string) {
      const res = await api<{ token: string }>("/auth/email-otp/verify", { method: "POST", body: { email, code } });
      await adoptSession(res.token);
    },
    requestWhatsappCode: (ident: WaIdent) => api<{ ok: boolean }>("/auth/wa-otp/request", { method: "POST", body: ident }),
    async signInWithWhatsappCode(ident: WaIdent, code: string) {
      const res = await api<{ token: string }>("/auth/wa-otp/verify", { method: "POST", body: { ...ident, code } });
      await adoptSession(res.token);
    },
    async signInWithPassword(email: string, password: string) {
      const res = await api<{ token: string }>("/auth/login", { method: "POST", body: { email, password } });
      await adoptSession(res.token);
    },
  };
}

export const client = createClient({
  baseUrl: (process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/+$/, ""),
  fetch: (input, init) => fetch(input, init),
  storage: () => (typeof window === "undefined" ? null : window.localStorage),
  onSessionEnd: () => {
    if (typeof window !== "undefined") window.location.replace("/login");
  },
});
