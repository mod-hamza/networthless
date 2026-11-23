import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  hashToken,
  parseMasterKey,
  rewrap,
  signPayload,
  verifyPayload,
} from "@/lib/crypto";

describe("envelope encryption", () => {
  it("round-trips strings and buffers", () => {
    expect(decrypt(encrypt("hello")).toString()).toBe("hello");
    const b = randomBytes(1000);
    expect(decrypt(encrypt(b)).equals(b)).toBe(true);
  });

  it("uses fresh DEK and IV each time", () => {
    expect(encrypt("x").equals(encrypt("x"))).toBe(false);
  });

  it("round-trips json", () => {
    const v = { a: 1, b: ["x", null] };
    expect(decryptJson(encryptJson(v))).toEqual(v);
  });

  it("enforces aad", () => {
    const blob = encrypt("secret", "user-1");
    expect(decrypt(blob, "user-1").toString()).toBe("secret");
    expect(() => decrypt(blob, "user-2")).toThrow();
    expect(() => decrypt(blob)).toThrow();
  });

  it("detects tampering in every region", () => {
    const blob = encrypt("secret");
    for (const i of [0, 5, 70, 80, blob.length - 1]) {
      const t = Buffer.from(blob);
      t[i] ^= 1;
      expect(() => decrypt(t)).toThrow();
    }
    expect(() => decrypt(blob.subarray(0, 20))).toThrow();
  });

  it("rewrap swaps the master key without touching the payload", () => {
    const oldK = randomBytes(32);
    const newK = randomBytes(32);
    const blob = encrypt("rotate me", "aad", oldK);
    const re = rewrap(blob, oldK, newK);
    expect(re.length).toBe(blob.length);
    expect(re.subarray(61).equals(blob.subarray(61))).toBe(true);
    expect(re.subarray(0, 61).equals(blob.subarray(0, 61))).toBe(false);
    expect(decrypt(re, "aad", newK).toString()).toBe("rotate me");
    expect(() => decrypt(re, "aad", oldK)).toThrow();
    expect(() => rewrap(blob, newK, oldK)).toThrow();
  });
});

describe("helpers", () => {
  it("hashToken is sha256 hex", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("parseMasterKey accepts base64 and hex 32 bytes only", () => {
    const k = randomBytes(32);
    expect(parseMasterKey(k.toString("base64")).equals(k)).toBe(true);
    expect(parseMasterKey(k.toString("hex")).equals(k)).toBe(true);
    expect(() => parseMasterKey("short")).toThrow(/MASTER_KEY/);
  });

  it("signed payloads verify, expire and reject tampering or wrong purpose", () => {
    const t = signPayload("p", { u: "1" }, 1000, 5000);
    expect(verifyPayload("p", t, 5500)).toEqual({ u: "1" });
    expect(verifyPayload("p", t, 6001)).toBeNull();
    expect(verifyPayload("q", t, 5500)).toBeNull();
    const [body, mac] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ p: "p", d: { u: "2" }, exp: 99999 })).toString("base64url");
    expect(verifyPayload("p", `${forged}.${mac}`, 5500)).toBeNull();
    expect(verifyPayload("p", `${body}.x`, 5500)).toBeNull();
  });
});
