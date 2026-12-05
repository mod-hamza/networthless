import { beforeEach, describe, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));

import { assertSafeUrl, isPrivateIp } from "@/server/notify/ssrf";

describe("isPrivateIp", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "127.0.0.1",
    "100.64.0.1",
    "100.127.255.254",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "not-an-ip",
  ])("blocks %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (ip) => {
      expect(isPrivateIp(ip)).toBe(false);
    },
  );
});

describe("assertSafeUrl", () => {
  beforeEach(() => lookup.mockReset());

  it("rejects non-http schemes", async () => {
    await expect(assertSafeUrl("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(assertSafeUrl("ftp://example.com/x")).rejects.toThrow(/http/);
    await expect(assertSafeUrl("gopher://example.com")).rejects.toThrow(/http/);
  });

  it("rejects malformed urls and embedded credentials", async () => {
    await expect(assertSafeUrl("not a url")).rejects.toThrow(/Invalid URL/);
    await expect(assertSafeUrl("https://user:pw@example.com/")).rejects.toThrow(/credentials/);
  });

  it("allows a host that resolves to a public address", async () => {
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const u = await assertSafeUrl("https://example.com/hook");
    expect(u.hostname).toBe("example.com");
  });

  it("blocks a host that resolves to a private address", async () => {
    lookup.mockResolvedValue([{ address: "192.168.0.10", family: 4 }]);
    await expect(assertSafeUrl("https://intranet.example.com/")).rejects.toThrow(/private/);
  });

  it("blocks when any of several records is private (DNS rebinding mix)", async () => {
    lookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    await expect(assertSafeUrl("https://mixed.example.com/")).rejects.toThrow(/private/);
  });

  it("blocks private ip literals without a DNS lookup", async () => {
    await expect(assertSafeUrl("http://127.0.0.1:8080/")).rejects.toThrow(/private/);
    await expect(assertSafeUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow(/private/);
    await expect(assertSafeUrl("http://[::1]/")).rejects.toThrow(/private/);
    await expect(assertSafeUrl("http://[fd00::1]/")).rejects.toThrow(/private/);
    await expect(assertSafeUrl("http://[::ffff:10.0.0.1]/")).rejects.toThrow(/private/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("blocks obfuscated ipv4 forms (decimal, hex)", async () => {
    await expect(assertSafeUrl("http://2130706433/")).rejects.toThrow(/private/);
    await expect(assertSafeUrl("http://0x7f000001/")).rejects.toThrow(/private/);
  });

  it("blocks localhost via DNS", async () => {
    lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    await expect(assertSafeUrl("http://localhost:3000/")).rejects.toThrow(/private/);
  });

  it("rejects when DNS returns no addresses", async () => {
    lookup.mockResolvedValue([]);
    await expect(assertSafeUrl("https://nope.invalid/")).rejects.toThrow(/private or reserved/);
  });

  it("allowPrivate skips the address check but still enforces scheme", async () => {
    const u = await assertSafeUrl("http://192.168.1.5:2586/", { allowPrivate: true });
    expect(u.port).toBe("2586");
    expect(lookup).not.toHaveBeenCalled();
    await expect(assertSafeUrl("file:///x", { allowPrivate: true })).rejects.toThrow(/http/);
  });
});
