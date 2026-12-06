import { describe, expect, it } from "vitest";
import { missingSecurityHeaders, normalizeBase, refusesOpenRedirect, sendsToLogin, smokeRoutes } from "@/lib/app/smoke";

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
    const good = new Headers({ "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "SAMEORIGIN", "content-security-policy": "frame-ancestors 'self'" });
    expect(missingSecurityHeaders(good)).toEqual([]);
    expect(missingSecurityHeaders(new Headers({ "x-content-type-options": "sniff" }))).toEqual([
      "x-content-type-options: nosniff",
      "referrer-policy",
      "x-frame-options: SAMEORIGIN",
      "content-security-policy: frame-ancestors 'self'",
    ]);
    // DENY would block the app's own report embed.
    expect(missingSecurityHeaders(new Headers({ "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" }))).toEqual([
      "x-frame-options: SAMEORIGIN",
      "content-security-policy: frame-ancestors 'self'",
    ]);
  });

  it("probes routes that exist: the clock answers 200, signed-out posts and an authenticated GET answer 401", () => {
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    let i = 0;
    const routes = smokeRoutes(() => ids[i++]);
    expect(routes).toEqual([
      { method: "POST", path: "/api/courses", status: 401 },
      { method: "GET", path: "/api/time", status: 200 },
      { method: "POST", path: "/api/account/delete", status: 401 },
      { method: "GET", path: `/api/c/${ids[0]}/jobs/${ids[1]}`, status: 401 },
    ]);
    // There is no GET /api/courses (the course list is a page), so it is not probed.
    expect(routes.some((r) => r.method === "GET" && r.path === "/api/courses")).toBe(false);
  });
});
