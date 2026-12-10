/**
 * First-run welcome for a newly set-up browser. Setting up a device records how it was set up; the welcome
 * screen shows until the user finishes it, once per device. Devices set up before this existed never see it.
 */
const MODES = new Set(["first", "pair", "recover", "reset"]);

/** Records that this browser was just set up (`mode`: first, pair, recover or reset). Call under the account lock. */
export async function startOnboarding(vault, mode) {
  if (!MODES.has(mode)) return;
  await vault.put("meta", "onboarding", { mode, startedAt: Date.now() });
}

/** The unfinished onboarding for this browser, or null. */
export async function pendingOnboarding(vault) {
  const record = await vault.get("meta", "onboarding");
  return record && MODES.has(record.mode) && !record.finishedAt ? { mode: record.mode } : null;
}

export async function finishOnboarding(vault) {
  const record = await vault.get("meta", "onboarding");
  if (record && !record.finishedAt) await vault.put("meta", "onboarding", { ...record, finishedAt: Date.now() });
}

/** Whether this account's identity was just created here, so this browser holds the only copy of it. */
export const isNewIdentity = mode => mode === "first" || mode === "reset";
