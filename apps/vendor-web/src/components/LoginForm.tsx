"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { client } from "@/lib/api";

/** E-mail then 6-digit code (the normal way, and also the "forgot password" path); a password tab for older accounts. */
export function LoginForm() {
  const router = useRouter();
  const invited = useSearchParams().get("email") ?? "";
  const [mode, setMode] = useState<"code" | "password">("code");
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState(invited);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  const sendCode = () =>
    run(async () => {
      await client.requestCode(email.trim());
      setSent(true);
      setWait(60);
    });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "code" && !sent) return void sendCode();
    void run(async () => {
      if (mode === "code") await client.signInWithCode(email.trim(), code.trim());
      else await client.signInWithPassword(email.trim(), password);
      router.replace("/");
    });
  }

  const tab = (value: "code" | "password", label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      className={"min-h-[44px] flex-1 rounded-md text-sm font-semibold " + (mode === value ? "bg-brand text-white" : "text-ink")}
      onClick={() => { setMode(value); setError(null); }}
    >
      {label}
    </button>
  );

  return (
    <form onSubmit={submit} className="card mt-6 space-y-4">
      <div role="tablist" aria-label="How to sign in" className="flex gap-1 rounded-lg bg-air p-1">
        {tab("code", "E-mail code")}
        {tab("password", "Password")}
      </div>
      <div>
        <label className="label" htmlFor="email">E-mail</label>
        <input id="email" type="email" required autoComplete="username" className="input" value={email} onChange={(e) => { setEmail(e.target.value); setSent(false); }} />
      </div>
      {mode === "code" && sent && (
        <div>
          <p role="status" className="mb-2 text-sm text-slate-700">If this e-mail is registered, a code has been sent to it.</p>
          <label className="label" htmlFor="code">6-digit code</label>
          <input id="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} className="input text-center text-2xl tracking-[.4em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        </div>
      )}
      {mode === "password" && (
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input id="password" type="password" required autoComplete="current-password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} />
          <p className="mt-1 text-sm text-slate-600">Forgot it? Use the e-mail code instead.</p>
        </div>
      )}
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn-primary w-full" disabled={busy}>
        {busy ? "Please wait…" : mode === "code" && !sent ? "Send code" : "Sign in"}
      </button>
      {mode === "code" && sent && (
        <button type="button" className="btn-secondary w-full" disabled={busy || wait > 0} onClick={sendCode}>
          {wait > 0 ? `Send again in ${wait}s` : "Send again"}
        </button>
      )}
    </form>
  );
}
