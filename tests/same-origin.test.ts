import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { foreignPost as actionForeign } from "@/lib/app/actions";
import { foreignPost as authForeign } from "@/lib/app/auth";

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

  it("the hosted store's check uses the same rule", async () => {
    const src = await readFile("lib/app/store/supabase.ts", "utf8");
    expect(src).toMatch(/from "@\/lib\/app\/same-origin"/);
  });
});

describe("Referrer-Policy", () => {
  it("is same-origin on Vercel and the local server, so same-origin form posts carry a real Origin", async () => {
    const vercel = JSON.parse(await readFile("vercel.json", "utf8")) as { headers: { headers: { key: string; value: string }[] }[] };
    const policy = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === "Referrer-Policy");
    expect(policy?.value).toBe("same-origin");
    expect(await readFile("server.ts", "utf8")).toContain(`res.setHeader("Referrer-Policy", "same-origin")`);
  });
});
