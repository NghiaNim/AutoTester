import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MakeAuth } from "@/lib/app/auth";
import { authProxy } from "@/lib/app/auth-proxy";
import { learnGuard } from "@/lib/services/learn-context";

const HOSTED = {
  STUDY_MODE: "hosted",
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  NEXT_PUBLIC_SITE_URL: "https://study.example.com",
  SIGNUPS: "open",
};
/** The learn screen must be refused before any session work, so Auth is never even built. */
const noAuth: MakeAuth = () => {
  throw new Error("auth should not be reached");
};

describe("learn is local only", () => {
  it.each(["/learn", "/learn/", "/api/learn", "/api/learn/materials", "/api/learn/quizzes/q1/attempts"])("the hosted proxy answers 404 for %s", async (p) => {
    const res = await authProxy(new NextRequest(`https://study.example.com${p}`), { env: HOSTED, makeAuth: noAuth });
    expect(res?.status).toBe(404);
  });

  it("the hosted proxy leaves other paths to sign-in as before", async () => {
    const res = await authProxy(new NextRequest("https://study.example.com/learning-notes"), { env: HOSTED, makeAuth: noAuth }).catch((e: Error) => e);
    expect(res).toBeInstanceOf(Error);
  });

  it("the local proxy does nothing", async () => {
    expect(await authProxy(new NextRequest("http://127.0.0.1:3000/learn"), { env: {}, makeAuth: noAuth })).toBeUndefined();
  });
});

describe("learnGuard", () => {
  afterEach(() => vi.unstubAllEnvs());
  const req = (method: string, headers: Record<string, string> = {}) => new Request("http://127.0.0.1:3000/api/learn/quizzes", { method, headers: { host: "127.0.0.1:3000", ...headers } });

  it("refuses every learn route in hosted mode", async () => {
    vi.stubEnv("STUDY_MODE", "hosted");
    expect(learnGuard(req("GET"))?.status).toBe(404);
    expect(learnGuard(req("POST", { origin: "http://127.0.0.1:3000" }))?.status).toBe(404);
  });

  it("lets the app's own page read and post locally", () => {
    vi.stubEnv("STUDY_MODE", "local");
    vi.stubEnv("VERCEL", "");
    expect(learnGuard(req("GET"))).toBeNull();
    expect(learnGuard(req("POST", { origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" }))).toBeNull();
  });

  it("refuses a post or delete from another site, or under a host that is not this computer", () => {
    vi.stubEnv("STUDY_MODE", "local");
    vi.stubEnv("VERCEL", "");
    expect(learnGuard(req("POST", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }))?.status).toBe(403);
    expect(learnGuard(req("DELETE", { origin: "https://evil.example" }))?.status).toBe(403);
    expect(learnGuard(new Request("http://rebound.example/api/learn/quizzes", { method: "POST", headers: { host: "rebound.example" } }))?.status).toBe(403);
  });
});
