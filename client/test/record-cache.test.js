import { describe, expect, it } from "vitest";
import { recordCache } from "../src/lib/whispr/record-cache.js";

const row = (id, iv, body) => ({ id, iv, ct: body });

function counter() {
  const calls = [];
  const decrypt = async stored => { calls.push(stored.id); return { id: stored.id, body: stored.ct }; };
  return { calls, decrypt };
}

describe("record cache", () => {
  it("decrypts each record once while its ciphertext is unchanged", async () => {
    const cache = recordCache();
    const { calls, decrypt } = counter();
    const rows = [row("a", "iv1", "hello"), row("b", "iv2", "there")];
    expect(await cache.list("message", rows, decrypt)).toEqual([{ id: "a", body: "hello" }, { id: "b", body: "there" }]);
    await cache.list("message", rows, decrypt);
    expect(calls).toEqual(["a", "b"]);
  });

  it("decrypts again when a row was rewritten (a new IV), even by another tab", async () => {
    const cache = recordCache();
    const { calls, decrypt } = counter();
    await cache.list("message", [row("a", "iv1", "draft")], decrypt);
    expect(await cache.list("message", [row("a", "iv9", "sent")], decrypt)).toEqual([{ id: "a", body: "sent" }]);
    expect(calls).toEqual(["a", "a"]);
  });

  it("drops records that are gone and keeps types apart", async () => {
    const cache = recordCache();
    const { calls, decrypt } = counter();
    await cache.list("message", [row("a", "iv1", "x"), row("b", "iv2", "y")], decrypt);
    await cache.list("contact", [row("a", "iv1", "contact")], decrypt);
    expect(await cache.list("message", [row("b", "iv2", "y")], decrypt)).toEqual([{ id: "b", body: "y" }]);
    // "a" was dropped from messages, so it is decrypted again if it comes back.
    await cache.list("message", [row("a", "iv1", "x")], decrypt);
    expect(calls).toEqual(["a", "b", "a", "a"]);
  });

  it("a write is remembered, so reading it back needs no decryption", async () => {
    const cache = recordCache();
    const { calls, decrypt } = counter();
    cache.remember("message", "a", "iv5", { id: "a", body: "new" });
    expect(await cache.read("message", row("a", "iv5", "ignored"), decrypt)).toEqual({ id: "a", body: "new" });
    cache.forget("message", "a");
    await cache.read("message", row("a", "iv5", "new"), decrypt);
    expect(calls).toEqual(["a"]);
  });

  it("returns copies, so changing a result never changes the cache", async () => {
    const cache = recordCache();
    const { decrypt } = counter();
    const source = { id: "a", body: "original" };
    cache.remember("message", "a", "iv1", source);
    source.body = "changed by the writer";
    const first = await cache.read("message", row("a", "iv1", ""), decrypt);
    first.body = "changed by a reader";
    expect(await cache.read("message", row("a", "iv1", ""), decrypt)).toEqual({ id: "a", body: "original" });
  });
});
