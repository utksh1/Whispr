"use client";

import { useEffect, useState } from "react";
import { TopAppBar } from "@/components/ui/TopAppBar";
import { BottomNavBar } from "@/components/ui/BottomNavBar";
import { Icon } from "@/components/ui/Icon";
import { deleteAccountIdentity, readAccountIdentity } from "@/lib/device-identity";
import {
  ensureProfile,
  getCurrentSupabaseUser,
  logoutFromSupabase,
  logoutFromAllDevices,
} from "@/lib/supabase-chat";
import { useRouter } from "next/navigation";


export default function SecurityPage() {
  const router = useRouter();
  const [isBusy, setIsBusy] = useState(false);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [storageError, setStorageError] = useState("");
  const [keyStats, setKeyStats] = useState({ count: 0, activeId: null });
  const hasLocalKeys = keyStats.count > 0;
  const hasPublishedKey = Boolean(profile?.hasPublicKey && profile?.activePublicKeyId);

  useEffect(() => {
    let cancelled = false;
    async function loadProfile() {
      const user = await getCurrentSupabaseUser();

      if (!user) {
        router.replace("/app");
        return;
      }

      const nextProfile = await ensureProfile(user);
      if (cancelled) return;
      setUser(user);
      setProfile(nextProfile);
      const { record: identity } = await readAccountIdentity(user.id, nextProfile);
      if (cancelled) return;

      if (identity?.keyring?.length) {
        setKeyStats({
          count: identity.keyring.length,
          activeId: identity.currentKeyId || identity.keyring[0]?.keyId || null,
        });
        return;
      }

      if (identity?.publicKey) {
        setKeyStats({
          count: 1,
          activeId: identity.currentKeyId || identity.uploadedKeyId || null,
        });
      }
    }

    loadProfile().catch(() => {
      if (!cancelled) setStorageError("Your stored device keys could not be read.");
    });
    return () => { cancelled = true; };
  }, [router]);

  const handleLogout = async () => {
    await logoutFromSupabase();
    router.replace("/app");
  };

  const handleNuke = async () => {
    if (!user?.id || !confirm("Delete this account’s encryption keys from this browser? This does not delete server messages or encrypted backups.")) {
      return;
    }

    setIsBusy(true);
    setStorageError("");
    try {
      if ((await getCurrentSupabaseUser())?.id !== user.id) {
        throw new Error("identity_account_changed");
      }
      await deleteAccountIdentity(user.id, profile);
      setKeyStats({ count: 0, activeId: null });
    } catch {
      setStorageError("The local key deletion could not be verified. Please try again.");
      setIsBusy(false);
      return;
    }
    try {
      await logoutFromSupabase();
      router.replace("/app");
    } catch {
      setStorageError("Local keys were deleted, but sign-out failed. Please sign out before returning to chat.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleRevokeSessions = async () => {
    if (!confirm("This will sign you out from all other devices. Proceed?")) {
      return;
    }

    setIsBusy(true);
    try {
      await logoutFromAllDevices();
      router.replace("/app");
    } catch (e) {
      console.error(e);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <main className="h-screen flex flex-col overflow-hidden bg-surface text-on-surface">
      <TopAppBar onLogout={handleLogout} />
      <div className="flex-1 flex overflow-hidden pt-24 pb-24 md:pb-0 max-w-screen-2xl mx-auto w-full">
        <aside className="hidden md:flex flex-col w-80 bg-surface-container-low h-full rounded-r-3xl mr-6 p-4">
          <div className="px-4 py-2">
            <h2 className="text-xl font-semibold tracking-tight text-on-surface mb-6 font-headline">Privacy</h2>
            <div className="space-y-4">
              <div
                className={`p-4 rounded-2xl border ${
                  hasPublishedKey
                    ? "bg-primary/10 border-primary/20"
                    : "bg-surface-container-lowest border-outline-variant/20"
                }`}
              >
                <p
                  className={`text-xs font-bold uppercase tracking-widest mb-1 ${
                    hasPublishedKey ? "text-primary" : "text-on-surface-variant"
                  }`}
                >
                  Status
                </p>
                <p className="text-sm font-medium">
                  {hasPublishedKey
                    ? "Public key published"
                    : hasLocalKeys
                    ? "Local key only"
                    : "No local key generated"}
                </p>
              </div>
              <div className="p-4 bg-surface-container-lowest rounded-2xl">
                <p className="text-[10px] text-on-surface-variant uppercase tracking-widest mb-1">Local Keyring</p>
                <p className="text-lg font-bold">{keyStats.count} Keys</p>
              </div>
            </div>
          </div>
        </aside>

        <section className="flex-1 bg-surface p-8 overflow-y-auto">
          <div className="max-w-2xl mx-auto">
            <header className="mb-12">
              <h1 className="text-4xl font-bold tracking-tight text-on-surface mb-2 font-headline">Security</h1>
              <p className="text-on-surface-variant font-light">Whispr uses zero-knowledge architecture. Your keys never leave this device unencrypted.</p>
            </header>

            {storageError && <p role="alert" className="mb-6 text-error">{storageError}</p>}
            <div className="space-y-6">
              <section className="bg-surface-container-low p-8 rounded-[3rem] border border-outline-variant/10">
                <h3 className="text-xl font-bold mb-6">Encryption Keys</h3>
                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-surface-container-lowest rounded-2xl">
                    <div>
                      <p className="font-bold">Published Public ID</p>
                      <p className="text-xs font-mono text-on-surface-variant opacity-60 truncate max-w-[200px]">
                        {profile?.activePublicKeyId || "Not published"}
                      </p>
                    </div>
                    <Icon
                      name={hasPublishedKey ? "verified" : "key_off"}
                      className={`text-2xl ${hasPublishedKey ? "text-primary" : "text-on-surface-variant"}`}
                    />
                  </div>
                  <div className="flex items-center justify-between p-4 bg-surface-container-lowest rounded-2xl">
                    <div>
                      <p className="font-bold">Local Active ID</p>
                      <p className="text-xs font-mono text-on-surface-variant opacity-60 truncate max-w-[200px]">
                        {keyStats.activeId || "Not generated"}
                      </p>
                    </div>
                    <Icon
                      name={hasLocalKeys ? "key" : "key_off"}
                      className={`text-2xl ${hasLocalKeys ? "text-primary" : "text-on-surface-variant"}`}
                    />
                  </div>
                  <div className="p-4 bg-surface-container-lowest rounded-2xl">
                    <p className="font-bold mb-1">Key Rotation</p>
                    <p className="text-sm text-on-surface-variant font-light leading-relaxed">
                      Whispr stores your local keyring on this device. Manual key rotation is not wired into this screen yet.
                    </p>
                  </div>
                </div>
              </section>

              <section className="bg-surface-container-low p-8 rounded-[3rem] border border-outline-variant/10">
                <h3 className="text-xl font-bold mb-6 text-error">Danger Zone</h3>
                <div className="space-y-3">
                  <button 
                    onClick={handleNuke}
                    disabled={isBusy || !user?.id}
                    className="w-full text-left p-6 bg-error-container/5 hover:bg-error-container/10 transition-colors rounded-[2rem] flex items-center justify-between group disabled:opacity-50"
                  >
                    <div>
                      <h4 className="font-bold text-error">Delete This Browser’s Keys</h4>
                      <p className="text-sm text-error/60 font-light">Removes the local keyring for this account. Server messages and encrypted backups are not deleted.</p>
                    </div>
                    <Icon name="delete_forever" className="text-2xl text-error" />
                  </button>
                  <button 
                    onClick={handleRevokeSessions}
                    disabled={isBusy}
                    className="w-full text-left p-6 bg-surface-container-highest rounded-[2rem] flex items-center justify-between group disabled:opacity-50"
                  >
                    <div>
                      <h4 className="font-bold">Revoke All Web Sessions</h4>
                      <p className="text-sm text-on-surface-variant font-light">Signs you out from all other devices.</p>
                    </div>
                    <Icon name="devices" className="text-2xl text-on-surface-variant" />
                  </button>
                </div>
              </section>
            </div>
          </div>
        </section>
      </div>
      <BottomNavBar />
    </main>
  );
}
