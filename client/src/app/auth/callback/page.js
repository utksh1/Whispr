"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { completeAuthCallback } from "@/lib/supabase-chat";

export default function AuthCallbackPage() {
  const router = useRouter();
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function finishCallback() {
      try {
        await completeAuthCallback(window.location.href);
        if (!cancelled) {
          router.replace("/app");
        }
      } catch (callbackError) {
        if (!cancelled) {
          setError(callbackError.message || "Could not complete sign-in.");
        }
      }
    }

    finishCallback();
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-slate-100">
      <section className="max-w-md text-center">
        <p className="text-xs uppercase tracking-[0.35em] text-cyan-300">Whispr</p>
        <h1 className="mt-4 text-3xl font-semibold">{error ? "Sign-in link issue" : "Verifying your sign-in..."}</h1>
        {error ? (
          <>
            <p className="mt-4 text-sm leading-6 text-rose-200">{error}</p>
            <button className="mt-6 rounded-full bg-white px-5 py-3 font-semibold text-slate-950" onClick={() => router.replace("/app")}>
              Return to Whispr
            </button>
          </>
        ) : (
          <p className="mt-4 text-sm text-slate-300">Please keep this page open while we verify the link.</p>
        )}
      </section>
    </main>
  );
}
