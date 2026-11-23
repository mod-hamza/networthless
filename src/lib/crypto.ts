import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Envelope encryption (AES-256-GCM).
 * Blob layout: version(1) | wrapped DEK (iv12 + tag16 + ct32 = 60) | iv(12) | tag(16) | ciphertext.
 * The DEK is random per blob and wrapped with the master key. `aad` binds a blob to its owner/context.
 */
const VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const WRAPPED_LEN = IV_LEN + TAG_LEN + KEY_LEN; // 60
const HEADER_LEN = 1 + WRAPPED_LEN + IV_LEN + TAG_LEN;

let warned = false;

/** Parse a master key given as base64 (32 bytes) or hex (64 chars). Throws a clear error otherwise. */
export function parseMasterKey(raw: string): Buffer {
  const s = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, "hex");
  const b = Buffer.from(s, "base64");
  if (b.length === KEY_LEN) return b;
  throw new Error("MASTER_KEY must be 32 bytes, base64 encoded (generate with: openssl rand -base64 32)");
}

export function getMasterKey(): Buffer {
  const raw = process.env.MASTER_KEY;
  if (raw && raw.trim()) return parseMasterKey(raw);
  if (process.env.NODE_ENV === "production") {
    throw new Error("MASTER_KEY is not set. Set it to 32 random bytes, base64 encoded (openssl rand -base64 32).");
  }
  if (!warned) {
    warned = true;
    console.warn("[crypto] MASTER_KEY is not set; using an insecure derived development key.");
  }
  return createHash("sha256").update("networthless-dev-master-key").digest();
}

function gcmEncrypt(key: Buffer, plain: Buffer, aad?: Buffer): { iv: Buffer; tag: Buffer; ct: Buffer } {
  const iv = randomBytes(IV_LEN);
  const c = createCipheriv("aes-256-gcm", key, iv);
  if (aad) c.setAAD(aad);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { iv, tag: c.getAuthTag(), ct };
}

function gcmDecrypt(key: Buffer, iv: Buffer, tag: Buffer, ct: Buffer, aad?: Buffer): Buffer {
  const d = createDecipheriv("aes-256-gcm", key, iv);
  if (aad) d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

const toAad = (aad?: string | Buffer) => (aad === undefined ? undefined : Buffer.from(aad));

export function encrypt(plain: Buffer | string, aad?: string | Buffer, master: Buffer = getMasterKey()): Buffer {
  const data = typeof plain === "string" ? Buffer.from(plain, "utf8") : plain;
  const dek = randomBytes(KEY_LEN);
  const wrapped = gcmEncrypt(master, dek);
  const body = gcmEncrypt(dek, data, toAad(aad));
  return Buffer.concat([Buffer.from([VERSION]), wrapped.iv, wrapped.tag, wrapped.ct, body.iv, body.tag, body.ct]);
}

export function decrypt(blob: Buffer | Uint8Array, aad?: string | Buffer, master: Buffer = getMasterKey()): Buffer {
  const buf = Buffer.from(blob);
  if (buf.length < HEADER_LEN || buf[0] !== VERSION) throw new Error("Invalid encrypted payload");
  let o = 1;
  const wIv = buf.subarray(o, (o += IV_LEN));
  const wTag = buf.subarray(o, (o += TAG_LEN));
  const wCt = buf.subarray(o, (o += KEY_LEN));
  const iv = buf.subarray(o, (o += IV_LEN));
  const tag = buf.subarray(o, (o += TAG_LEN));
  const ct = buf.subarray(o);
  try {
    const dek = gcmDecrypt(master, wIv, wTag, wCt);
    return gcmDecrypt(dek, iv, tag, ct, toAad(aad));
  } catch {
    throw new Error("Decryption failed");
  }
}

export function decryptString(blob: Buffer | Uint8Array, aad?: string | Buffer): string {
  return decrypt(blob, aad).toString("utf8");
}

export function encryptJson(value: unknown, aad?: string | Buffer): Buffer {
  return encrypt(JSON.stringify(value), aad);
}

export function decryptJson<T = unknown>(blob: Buffer | Uint8Array, aad?: string | Buffer): T {
  return JSON.parse(decryptString(blob, aad)) as T;
}

/** Key rotation: unwrap the DEK with the old master key and wrap it with the new one. Payload untouched. */
export function rewrap(blob: Buffer | Uint8Array, oldMaster: Buffer, newMaster: Buffer): Buffer {
  const buf = Buffer.from(blob);
  if (buf.length < HEADER_LEN || buf[0] !== VERSION) throw new Error("Invalid encrypted payload");
  const wIv = buf.subarray(1, 1 + IV_LEN);
  const wTag = buf.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
  const wCt = buf.subarray(1 + IV_LEN + TAG_LEN, 1 + WRAPPED_LEN);
  let dek: Buffer;
  try {
    dek = gcmDecrypt(oldMaster, wIv, wTag, wCt);
  } catch {
    throw new Error("Rewrap failed: wrong old master key");
  }
  const w = gcmEncrypt(newMaster, dek);
  return Buffer.concat([Buffer.from([VERSION]), w.iv, w.tag, w.ct, buf.subarray(1 + WRAPPED_LEN)]);
}

/** sha256 hex. For high-entropy tokens only (session, API token, recovery codes). */
export function hashToken(t: string): string {
  return createHash("sha256").update(t).digest("hex");
}

function signingKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", getMasterKey(), Buffer.alloc(0), "networthless-signing-v1", 32));
}

/** Short-lived signed token (HMAC-SHA256). `purpose` prevents cross-use between token kinds. */
export function signPayload(purpose: string, payload: Record<string, unknown>, ttlMs: number, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ p: purpose, d: payload, exp: now + ttlMs })).toString("base64url");
  const mac = createHmac("sha256", signingKey()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

/** Returns the payload, or null when tampered, expired or for another purpose. */
export function verifyPayload<T = Record<string, unknown>>(purpose: string, token: string, now = Date.now()): T | null {
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac("sha256", signingKey()).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { p: string; d: T; exp: number };
    if (parsed.p !== purpose || typeof parsed.exp !== "number" || parsed.exp < now) return null;
    return parsed.d;
  } catch {
    return null;
  }
}
