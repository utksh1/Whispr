// Shared byte/JSON encodings for the Whispr protocol (Docs/SYSTEM_DESIGN.md §4.1).
// Mirrors api/src/protocol.js; both are checked against api/test/vectors/canonical.json.

const PAD_BLOCK = 256;

export class ProtocolError extends Error {
  constructor(code) {
    super(code);
    this.name = "ProtocolError";
    this.code = code;
  }
}

export function toB64u(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64u(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) throw new ProtocolError("bad_base64url");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Canonical JSON: sorted keys, no whitespace; only strings, safe integers, booleans and plain objects. */
export function canonical(value) {
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new ProtocolError("non_integer_number");
    return String(value);
  }
  if (value && typeof value === "object" && !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype) {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  throw new ProtocolError("unsupported_canonical_value");
}

export const utf8 = (text) => new TextEncoder().encode(text);
export const canonicalBytes = (value) => utf8(canonical(value));

/** ISO/IEC 7816-4 padding to a multiple of 256 bytes, hiding exact message length. */
export function pad(bytes) {
  const size = Math.ceil((bytes.length + 1) / PAD_BLOCK) * PAD_BLOCK;
  const out = new Uint8Array(size);
  out.set(bytes);
  out[bytes.length] = 0x80;
  return out;
}

export function unpad(bytes) {
  let end = bytes.length - 1;
  while (end >= 0 && bytes[end] === 0) end -= 1;
  if (end < 0 || bytes[end] !== 0x80) throw new ProtocolError("bad_padding");
  return bytes.slice(0, end);
}
