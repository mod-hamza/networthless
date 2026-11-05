import { describe, expect, it } from "vitest";
import { clientIp } from "@/server/auth/ip";
import { lockoutDelaySeconds } from "@/server/auth/lockout";

describe("clientIp", () => {
  it("ignores X-Forwarded-For without TRUSTED_PROXIES", () => {
    expect(clientIp("1.2.3.4", "")).toBeNull();
    expect(clientIp("1.2.3.4", undefined)).toBeNull();
  });
  it("returns right-most untrusted hop", () => {
    expect(clientIp("9.9.9.9, 1.2.3.4, 10.0.0.2", "10.0.0.2")).toBe("1.2.3.4");
    expect(clientIp("1.2.3.4", "10.0.0.0/8")).toBe("1.2.3.4");
    expect(clientIp("6.6.6.6, 10.1.1.1, 10.2.2.2", "10.0.0.0/8")).toBe("6.6.6.6");
  });
  it("null when header missing", () => {
    expect(clientIp(null, "10.0.0.1")).toBeNull();
  });
});

describe("lockoutDelaySeconds", () => {
  it("is zero below threshold then doubles to a cap", () => {
    expect(lockoutDelaySeconds(4)).toBe(0);
    expect(lockoutDelaySeconds(5)).toBe(30);
    expect(lockoutDelaySeconds(6)).toBe(60);
    expect(lockoutDelaySeconds(7)).toBe(120);
    expect(lockoutDelaySeconds(30)).toBe(3600);
  });
});
