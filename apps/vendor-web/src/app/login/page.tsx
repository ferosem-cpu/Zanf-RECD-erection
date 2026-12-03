import { Suspense } from "react";
import { LoginForm } from "@/components/LoginForm";

export default function LoginPage() {
  return (
    <main id="main" className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/zanf-logo.svg" alt="Zan-F Power Systems" width={180} height={62} className="mx-auto h-16 w-auto" />
      <p className="eyebrow mt-4 text-center">Vendor Portal</p>
      <h1 className="mt-1 text-center text-2xl">Sign in</h1>
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
