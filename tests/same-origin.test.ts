import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { foreignPost as actionForeign } from "@/lib/app/actions";
import { foreignPost as authForeign } from "@/lib/app/auth";
import { mockFileResponse } from "@/lib/app/mock";

// With Referrer-Policy: no-referrer, Chrome sends `Origin: null` on a same-origin form post. Sec-Fetch-Site is set by the
// browser and cannot be forged by a page, so `Origin: null` is trusted only when it says same-origin.
const req = (host: string, headers: Record<string, string>) => new Request(`http://${host}/x`, { method: "POST", headers: { host, ...headers } });
const HOST = "study.example.com";
const LOCAL = "localhost:3000";

describe("Origin: null on form posts", () => {
  it("auth: allowed with Sec-Fetch-Site same-origin", () => {
    expect(authForeign(req(HOST, { origin: "null", "sec-fetch-site": "same-origin" }))).toBeNull();
  });
  it("auth: refused with Sec-Fetch-Site cross-site", () => {
    expect(authForeign(req(HOST, { origin: "null", "sec-fetch-site": "cross-site" }))?.status).toBe(403);
  });
  it("auth: refused with no Sec-Fetch-Site", () => {
    expect(authForeign(req(HOST, { origin: "null" }))?.status).toBe(403);
  });
  it("auth: refused with Sec-Fetch-Site same-site (a sibling subdomain)", () => {
    expect(authForeign(req(HOST, { origin: "null", "sec-fetch-site": "same-site" }))?.status).toBe(403);
  });
  it("auth: a matching Origin still passes and a foreign one is still refused", () => {
    expect(authForeign(req(HOST, { origin: `https://${HOST}` }))).toBeNull();
    expect(authForeign(req(HOST, { origin: "https://evil.com", "sec-fetch-site": "same-origin" }))?.status).toBe(403);
  });

  it("actions: allowed with Sec-Fetch-Site same-origin", () => {
    expect(actionForeign(req(LOCAL, { origin: "null", "sec-fetch-site": "same-origin" }), { root: "/tmp", lanHost: null })).toBeNull();
  });
  it("actions: refused with cross-site or no Sec-Fetch-Site", () => {
    expect(actionForeign(req(LOCAL, { origin: "null", "sec-fetch-site": "cross-site" }), { root: "/tmp", lanHost: null })?.status).toBe(403);
    expect(actionForeign(req(LOCAL, { origin: "null" }), { root: "/tmp", lanHost: null })?.status).toBe(403);
  });

  // The hosted store's guard is tested by behaviour in app-store.test.ts ("Origin: null ...").
});

describe("Referrer-Policy", () => {
  it("is same-origin on Vercel and the local server, so same-origin form posts carry a real Origin", async () => {
    const vercel = JSON.parse(await readFile("vercel.json", "utf8")) as { headers: { headers: { key: string; value: string }[] }[] };
    const policy = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === "Referrer-Policy");
    expect(policy?.value).toBe("same-origin");
    expect(await readFile("server.ts", "utf8")).toContain(`res.setHeader("Referrer-Policy", "same-origin")`);
  });
});

describe("framing", () => {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  const rules = async () => (JSON.parse(await readFile("vercel.json", "utf8")) as { headers: Rule[] }).headers;

  it("Vercel lets the app frame its own pages (the report embed) and nobody else", async () => {
    const all = await rules();
    const every = all.find((r) => r.source === "/(.*)")!;
    expect(every.headers.find((h) => h.key === "X-Frame-Options")?.value).toBe("SAMEORIGIN");
    const csp = all.flatMap((r) => r.headers.filter((h) => h.key === "Content-Security-Policy").map((h) => ({ source: r.source, value: h.value })));
    expect(csp).toEqual([{ source: "/((?!api/c/).*)", value: "frame-ancestors 'self'" }]);
  });

  it("the local server sends the same framing headers", async () => {
    const src = await readFile("server.ts", "utf8");
    expect(src).toContain(`res.setHeader("X-Frame-Options", "SAMEORIGIN")`);
    expect(src).toContain(`res.setHeader("Content-Security-Policy", "frame-ancestors 'self'")`);
  });

  it("the served report keeps its sandbox and may be framed only by the app", () => {
    const csp = mockFileResponse(new Uint8Array([60]), "report.html", 1).headers.get("content-security-policy")!;
    expect(csp).toContain("sandbox");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
  });
});
