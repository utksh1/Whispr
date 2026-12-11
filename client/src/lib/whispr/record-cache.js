/**
 * Decrypted vault records, kept in memory while the page is open, so the regular sync does not decrypt the
 * whole history again on every pass.
 *
 * An entry is reused only while the stored row still carries the IV it was decrypted from. Every write uses
 * a fresh random IV, so the same IV means the same ciphertext, even when another tab wrote it. (Ciphertext
 * tampered with under the same IV would fail authentication anyway; the cache keeps the authentic value.)
 * Values are copied on the way in and out, so callers can never change what is cached; the maps themselves
 * are private and updated in place.
 */
export function recordCache() {
  const byType = new Map();
  const copy = value => structuredClone(value);
  const entriesOf = type => {
    if (!byType.has(type)) byType.set(type, new Map());
    return byType.get(type);
  };
  const reusable = (hit, row) => hit !== undefined && hit.iv === row.iv;

  return {
    /** One row: the cached value, or `decrypt(row)` remembered for next time. */
    async read(type, row, decrypt) {
      const entries = entriesOf(type);
      const hit = entries.get(row.id);
      if (reusable(hit, row)) return copy(hit.value);
      const value = await decrypt(row);
      entries.set(row.id, { iv: row.iv, value });
      return copy(value);
    },

    /** All rows of a type. Entries for rows that are gone (deleted here or in another tab) are dropped. */
    async list(type, rows, decrypt) {
      const previous = entriesOf(type);
      const entries = await Promise.all(rows.map(async row => {
        const hit = previous.get(row.id);
        return [row.id, reusable(hit, row) ? hit : { iv: row.iv, value: await decrypt(row) }];
      }));
      byType.set(type, new Map(entries));
      return entries.map(([, entry]) => copy(entry.value));
    },

    /** After a write: the value just encrypted under `iv`, so the next read needs no decryption. */
    remember(type, id, iv, value) {
      entriesOf(type).set(id, { iv, value: copy(value) });
    },

    forget(type, id) {
      entriesOf(type).delete(id);
    },
  };
}
