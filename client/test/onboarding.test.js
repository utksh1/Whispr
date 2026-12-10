import { describe, expect, it } from "vitest";
import { finishOnboarding, isNewIdentity, pendingOnboarding, startOnboarding } from "../src/lib/whispr/onboarding";

function memoryVault() {
  const rows = new Map();
  return {
    async get(type, id) { return structuredClone(rows.get(`${type}:${id}`)); },
    async put(type, id, value) { rows.set(`${type}:${id}`, structuredClone(value)); },
  };
}

describe("onboarding", () => {
  it("shows once for a newly set-up browser, until finished", async () => {
    const vault = memoryVault();
    await startOnboarding(vault, "first");
    expect(await pendingOnboarding(vault)).toEqual({ mode: "first" });
    await finishOnboarding(vault);
    expect(await pendingOnboarding(vault)).toBeNull();
    await finishOnboarding(vault);
    expect(await pendingOnboarding(vault)).toBeNull();
  });

  it("never shows on a browser set up before onboarding existed, or for an unknown setup", async () => {
    expect(await pendingOnboarding(memoryVault())).toBeNull();
    const vault = memoryVault();
    await startOnboarding(vault, "something-else");
    expect(await pendingOnboarding(vault)).toBeNull();
  });

  it("treats only a new or reset identity as the browser holding the only copy of it", () => {
    expect(["first", "reset"].every(isNewIdentity)).toBe(true);
    expect(["pair", "recover"].some(isNewIdentity)).toBe(false);
  });
});
