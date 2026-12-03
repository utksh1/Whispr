import { afterEach, describe, expect, it, vi } from "vitest";
import { isDemoAdminEnabled } from "../src/lib/supabase-admin";

describe("demo admin access", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("never enables privileged demo admin APIs in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ENABLE_DEMO_ADMIN", "true");

    expect(isDemoAdminEnabled()).toBe(false);
  });

  it("requires an explicit flag outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ENABLE_DEMO_ADMIN", "");

    expect(isDemoAdminEnabled()).toBe(false);

    vi.stubEnv("ENABLE_DEMO_ADMIN", "true");
    expect(isDemoAdminEnabled()).toBe(true);
  });
});
