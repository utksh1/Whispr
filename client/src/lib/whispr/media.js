/**
 * Encrypted media (Docs/SYSTEM_DESIGN.md §8.3). Each file is encrypted in the browser with a fresh
 * AES-256-GCM key and uploaded straight to object storage; the key travels only inside the end-to-end
 * encrypted message. Still images are re-encoded (smaller, and stripped of EXIF/location data) first.
 */
import { apiRequest } from "./api.js";
import { fromB64u, toB64u, utf8 } from "./encoding.js";

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
/** AES-GCM adds a 12-byte IV (stored in front) and a 16-byte tag. */
const OVERHEAD = 28;
const MAX_EDGE_PX = 2048;
const THUMB_EDGE_PX = 32;
const MAX_THUMB_CHARS = 3000;
const MAX_NAME_CHARS = 120;
const MAX_DIMENSION = 20000;
/** Images up to this size load as soon as they are shown; larger files, and everything else, wait for a click. */
export const AUTOLOAD_BYTES = 5 * 1024 * 1024;
const MAX_PARALLEL_DOWNLOADS = 3;
/** Decrypted media kept in this browser; the oldest files are dropped beyond this (and fetched again if still on the server). */
const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
/** The extension a saved file gets for each inline type, so a "photo" can never be saved as e.g. invoice.exe. */
const EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif",
  "video/mp4": "mp4", "video/webm": "webm", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/webm": "weba",
  "audio/wav": "wav" };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MIME = /^[a-z]+\/[a-z0-9][a-z0-9.+-]{0,99}$/;
/** Re-encodable still images. GIFs are left alone so animations survive. */
const COMPRESSIBLE = new Set(["image/jpeg", "image/png", "image/webp", "image/avif", "image/bmp"]);
/** Types shown inline. Anything else (including SVG and HTML) is only ever offered as a download. */
const INLINE = new Set(["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif",
  "video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/webm", "audio/wav"]);
// Control characters and bidi overrides, which can disguise a file name (e.g. "photo‮gpj.exe").
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g;

/** How the thread shows an attachment: "image", "video", "audio" or "file". */
export function mediaKind(type) {
  if (!INLINE.has(type)) return "file";
  return type.split("/")[0];
}

/** The name to save a file under: inline types always get the extension of their real type. */
export function saveName(attachment) {
  const extension = EXTENSIONS[attachment.type];
  return extension ? attachment.name.replace(/\.[A-Za-z0-9]{1,5}$/, "") + "." + extension : attachment.name;
}

export function attachmentLabel(attachment) {
  const kind = mediaKind(attachment.type);
  return kind === "image" ? "Photo" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : attachment.name;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function cleanName(name) {
  const base = String(name ?? "").split(/[\\/]/).pop().replace(UNSAFE_NAME_CHARS, "").trim();
  return base.slice(0, MAX_NAME_CHARS) || "file";
}

const isDimension = value => value === undefined || (Number.isSafeInteger(value) && value >= 1 && value <= MAX_DIMENSION);

/** Validates an attachment descriptor from a message and rebuilds it from known fields, or returns null. */
export function cleanAttachment(value) {
  if (!value || typeof value !== "object" || !UUID.test(value.id ?? "") || !/^[A-Za-z0-9_-]{43}$/.test(value.key ?? "") ||
      typeof value.type !== "string" || !MIME.test(value.type) || typeof value.name !== "string" ||
      cleanName(value.name) !== value.name || !Number.isSafeInteger(value.size) || value.size < 1 ||
      value.size > MAX_MEDIA_BYTES || !isDimension(value.width) || !isDimension(value.height) ||
      (value.thumb !== undefined && (typeof value.thumb !== "string" || !/^[A-Za-z0-9_-]{1,3000}$/.test(value.thumb)))) {
    return null;
  }
  return { id: value.id, key: value.key, type: value.type, name: value.name, size: value.size,
    ...(value.width === undefined ? {} : { width: value.width }), ...(value.height === undefined ? {} : { height: value.height }),
    ...(value.thumb === undefined ? {} : { thumb: value.thumb }) };
}

function drawScaled(bitmap, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const toBlob = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));

/** Browsers that cannot encode WebP return PNG instead: then use JPEG, or PNG for images that may be transparent. */
async function encodeImage(canvas, sourceType) {
  const webp = await toBlob(canvas, "image/webp", 0.82);
  if (webp?.type === "image/webp") return webp;
  return sourceType === "image/png" ? toBlob(canvas, "image/png") : toBlob(canvas, "image/jpeg", 0.85);
}

const renamed = (name, type) => name.replace(/\.[A-Za-z0-9]{1,5}$/, "") + "." + type.split("/")[1].replace("jpeg", "jpg");

/**
 * Shrinks a still image to at most 2048 px on its long edge and re-encodes it, which also drops EXIF and
 * location metadata, and makes a tiny preview. Other files, and images the browser cannot decode, pass through.
 * Returns { bytes, type, name, width?, height?, thumb?, keepsMetadata }: `keepsMetadata` is true for photos and
 * videos sent unchanged, which may still carry the camera's location, so the caller can warn first.
 */
export async function prepareMedia(file) {
  const name = cleanName(file.name);
  const type = MIME.test(file.type) ? file.type : "application/octet-stream";
  if (COMPRESSIBLE.has(type) && typeof createImageBitmap === "function") {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const full = drawScaled(bitmap, MAX_EDGE_PX);
      const image = await encodeImage(full, type);
      const thumbBlob = await toBlob(drawScaled(bitmap, THUMB_EDGE_PX), "image/jpeg", 0.6);
      const thumb = thumbBlob && toB64u(new Uint8Array(await thumbBlob.arrayBuffer()));
      if (image) {
        return { bytes: new Uint8Array(await image.arrayBuffer()), type: image.type, name: cleanName(renamed(name, image.type)),
          width: full.width, height: full.height, keepsMetadata: false,
          ...(thumb && thumb.length <= MAX_THUMB_CHARS ? { thumb } : {}) };
      }
    } catch {
      // Not decodable in this browser (or corrupt): send the file unchanged.
    } finally {
      bitmap?.close();
    }
  }
  const keepsMetadata = type.startsWith("video/") || (type.startsWith("image/") && type !== "image/gif") ||
    /\.(heic|heif|tiff?|jpe?g|png|webp|avif|mov|mp4|m4v|3gp)$/i.test(name);
  return { bytes: new Uint8Array(await file.arrayBuffer()), type, name, keepsMetadata };
}

/** Keeps decrypted media, dropping the oldest cached files past the cap. A full disk never fails the caller. */
async function cacheMedia(vault, id, bytes) {
  try {
    await vault.putBytes("media", id, bytes);
    await vault.put("media-meta", id, { id, size: bytes.length, at: Date.now() });
    const entries = (await vault.list("media-meta")).sort((a, b) => b.at - a.at);
    let total = 0;
    for (const entry of entries) {
      total += entry.size;
      if (total <= MAX_CACHE_BYTES || entry.id === id) continue;
      await vault.remove("media", entry.id);
      await vault.remove("media-meta", entry.id);
    }
  } catch {
    // Storage full or unavailable: the file still shows now and is fetched again next time.
  }
}

/** Forgets a cached file (e.g. when its conversation is deleted). */
export async function forgetMedia(vault, id) {
  await vault.remove("media", id);
  await vault.remove("media-meta", id);
}

let running = 0;
const waiting = [];
/** Runs at most MAX_PARALLEL_DOWNLOADS downloads at once, so a thread full of files cannot flood the browser. */
async function inTurn(task) {
  if (running >= MAX_PARALLEL_DOWNLOADS) await new Promise(resolve => waiting.push(resolve));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

const aad = id => utf8("whispr.media.v1:" + id);

async function encrypt(id, bytes) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(id) }, key, bytes));
  const data = new Uint8Array(iv.length + ct.length);
  data.set(iv);
  data.set(ct, iv.length);
  return { key: toB64u(raw), data };
}

async function decrypt(attachment, data) {
  if (data.length !== attachment.size + OVERHEAD) throw new Error("media_corrupt");
  const key = await crypto.subtle.importKey("raw", fromB64u(attachment.key), "AES-GCM", false, ["decrypt"]);
  try {
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: data.subarray(0, 12), additionalData: aad(attachment.id) }, key, data.subarray(12)));
  } catch {
    throw new Error("media_corrupt");
  }
}

/**
 * Encrypts and uploads a prepared file. Returns the descriptor to put in the message; the plaintext is
 * cached in this browser's vault so the sender never downloads its own file.
 */
export async function uploadAttachment(vault, prepared) {
  if (!prepared.bytes.length) throw new Error("media_empty");
  if (prepared.bytes.length > MAX_MEDIA_BYTES) throw new Error("media_too_large");
  const { id, upload } = await apiRequest("/v1/media", { method: "POST", body: { size: prepared.bytes.length + OVERHEAD } });
  const { key, data } = await encrypt(id, prepared.bytes);
  // The URL signs this exact type: the store refuses anything that could be served back as a page.
  const response = await fetch(upload.url, { method: "PUT", body: data, credentials: "omit", cache: "no-store",
    headers: { "Content-Type": upload.headers?.["Content-Type"] ?? "application/octet-stream" } });
  if (!response.ok) throw new Error("media_upload_failed");
  await apiRequest(`/v1/media/${id}/complete`, { method: "POST", body: {} });
  const attachment = cleanAttachment({ id, key, type: prepared.type, name: prepared.name, size: prepared.bytes.length,
    width: prepared.width, height: prepared.height, thumb: prepared.thumb });
  if (!attachment) throw new Error("media_invalid");
  await cacheMedia(vault, id, prepared.bytes);
  return attachment;
}

/** Inline types keep their type; everything else becomes opaque bytes the browser will only download. */
export const mediaBlob = (attachment, bytes) =>
  new Blob([bytes], { type: mediaKind(attachment.type) === "file" ? "application/octet-stream" : attachment.type });

/**
 * The decrypted file, from this browser's vault or else downloaded once and kept. The server keeps media
 * for 14 days; after that only devices that already opened it still have it.
 */
export async function loadAttachment(vault, attachment) {
  const cached = await vault.getBytes("media", attachment.id);
  if (cached) return mediaBlob(attachment, cached);
  return inTurn(async () => {
    let url;
    try {
      ({ url } = await apiRequest(`/v1/media/${attachment.id}`));
    } catch (error) {
      throw new Error(error?.status === 404 ? "media_expired" : "media_unavailable");
    }
    const response = await fetch(url, { credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error(response.status === 404 ? "media_expired" : "media_unavailable");
    // Refuse a body of the wrong size before buffering it.
    const declared = response.headers.get("content-length");
    if (declared !== null && Number(declared) !== attachment.size + OVERHEAD) {
      await response.body?.cancel();
      throw new Error("media_corrupt");
    }
    const bytes = await decrypt(attachment, new Uint8Array(await response.arrayBuffer()));
    if (bytes.length !== attachment.size) throw new Error("media_corrupt");
    await cacheMedia(vault, attachment.id, bytes);
    return mediaBlob(attachment, bytes);
  });
}
