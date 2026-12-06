import { describe, expect, it } from "vitest";
import { missingSecurityHeaders, normalizeBase, refusesOpenRedirect, sendsToLogin } from "@/lib/app/smoke";

describe("smoke check helpers", () => {
  it("normalizes the site address", () => {
    expect(normalizeBase("https://study.example.com/")).toBe("https://study.example.com");
    expect(normalizeBase("  http://localhost:3000  ")).toBe("http://localhost:3000");
    expect(() => normalizeBase("study.example.com")).toThrow(/http/);
    expect(() => normalizeBase("ftp://x.test")).toThrow(/http/);
  });

  it("knows a redirect to the login page", () => {
    expect(sendsToLogin(307, "/login?next=%2F")).toBe(true);
    expect(sendsToLogin(302, "https://study.example.com/login", "https://study.example.com")).toBe(true);
    expect(sendsToLogin(200, null)).toBe(false);
    expect(sendsToLogin(307, "/somewhere")).toBe(false);
    expect(sendsToLogin(307, "https://evil.test/login", "https://study.example.com")).toBe(false);
  });

  it("accepts only a callback that stays on the site", () => {
    const base = "https://study.example.com";
    expect(refusesOpenRedirect(307, "/login?next=%2F&error=link", base)).toBe(true);
    expect(refusesOpenRedirect(307, `${base}/login?error=link`, base)).toBe(true);
    expect(refusesOpenRedirect(307, "//evil.test", base)).toBe(false);
    expect(refusesOpenRedirect(307, "https://evil.test/x", base)).toBe(false);
    expect(refusesOpenRedirect(200, null, base)).toBe(false);
  });

  it("lists the security headers a response lacks", () => {
    const good = new Headers({ "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY" });
    expect(missingSecurityHeaders(good)).toEqual([]);
    expect(missingSecurityHeaders(new Headers({ "x-content-type-options": "sniff" }))).toEqual(["x-content-type-options: nosniff", "referrer-policy", "x-frame-options"]);
  });
});
