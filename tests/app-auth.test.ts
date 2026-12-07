import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_ERRORS, callbackRoute, googleRoute, safeNext, sendLinkRoute, signOutRoute } from "@/lib/app/auth";
import type { AuthApi, AuthError, CookieJar, MakeAuth } from "@/lib/app/auth";
import { authProxy } from "@/lib/app/auth-proxy";
import { hostedContext } from "@/lib/app/store";
import { proxy } from "@/proxy";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HOST = "study.example.com";
const SITE = `https://${HOST}`;
const TOKEN = "sb-test-auth-token";
const HOSTED = {
  STUDY_MODE: "hosted",
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  NEXT_PUBLIC_SITE_URL: SITE,
  SIGNUPS: "open",
};
const NO_STORE = { "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0" };

/**
 * A scripted Supabase auth client. The session lives in the TOKEN cookie, read through the jar the code under test gave it:
 * "live" is signed in, "stale" is refreshed (a new cookie is written), "revoked" is cleared, "down" means Auth cannot be reached.
 */
type Call = [string, ...unknown[]];
function fakeAuth(calls: Call[], opts: { otpError?: AuthError; oauthUrl?: string } = {}): MakeAuth {
  return (jar: CookieJar): AuthApi => {
    // Like the real client, a session it has just written (code exchange, refresh) is the one it uses next.
    let current: string | undefined;
    const token = () => current ?? jar.getAll().find((c) => c.name === TOKEN)?.value;
    const write = (value: string, maxAge?: number) => {
      current = value;
      jar.setAll([{ name: TOKEN, value, options: { path: "/", maxAge, httpOnly: false, sameSite: "lax" } }], NO_STORE);
    };
    const session = async () => {
      const t = token();
      if (t === "live") return { claims: { sub: A, email: "ann@example.com" } };
      if (t === "stale") {
        write("live");
        return { claims: { sub: A, email: "ann@example.com" } };
      }
      if (t === "revoked") {
        write("", 0);
        return { error: { name: "AuthApiError", status: 400, message: "Invalid Refresh Token: Refresh Token Not Found" } };
      }
      if (t === "down") return { error: { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" } };
      return {};
    };
    return {
      async getClaims() {
        calls.push(["getClaims"]);
        const s = await session();
        return { data: s.claims ? { claims: s.claims } : null, error: s.error ?? null };
      },
      async getUser() {
        calls.push(["getUser"]);
        const s = await session();
        if (s.claims) return { data: { user: { id: s.claims.sub, email: s.claims.email, email_confirmed_at: "2026-12-01T00:00:00Z" } }, error: null };
        return { data: { user: null }, error: s.error ?? { name: "AuthSessionMissingError", status: 400, message: "Auth session missing!" } };
      },
      async signInWithOtp(credentials) {
        calls.push(["signInWithOtp", credentials]);
        return { data: { user: null, session: null }, error: opts.otpError ?? null };
      },
      async signInWithOAuth(credentials) {
        calls.push(["signInWithOAuth", credentials]);
        jar.setAll([{ name: `${TOKEN}-code-verifier`, value: "verifier", options: { path: "/" } }], {});
        return { data: { provider: "google", url: opts.oauthUrl ?? "https://proj.supabase.test/auth/v1/authorize?provider=google" }, error: null };
      },
      async exchangeCodeForSession(code) {
        calls.push(["exchangeCodeForSession", code]);
        if (code !== "good-code") return { data: { user: null, session: null }, error: { name: "AuthApiError", status: 400, message: "invalid flow state" } };
        write("live");
        return { data: { user: null, session: null }, error: null };
      },
      async verifyOtp(params) {
        calls.push(["verifyOtp", params]);
        if (params.token_hash !== "good-hash") return { data: { user: null, session: null }, error: { name: "AuthApiError", status: 403, message: "expired" } };
        write("live");
        return { data: { user: null, session: null }, error: null };
      },
      async signOut(options) {
        calls.push(options ? ["signOut", options] : ["signOut"]);
        write("", 0);
        return { error: null };
      },
    };
  };
}

const form = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { host: HOST, origin: SITE, "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
const get = (url: string, cookie?: string) => new Request(url, { headers: { host: HOST, ...(cookie ? { cookie: `${TOKEN}=${cookie}` } : {}) } });
const page = (path: string, cookie?: string) => new NextRequest(`${SITE}${path}`, { headers: { host: HOST, ...(cookie ? { cookie: `${TOKEN}=${cookie}` } : {}) } });
const setCookies = (res: Response) => res.headers.getSetCookie();
const location = (res: Response) => res.headers.get("location");

let calls: Call[];
beforeEach(() => {
  calls = [];
});

describe("safeNext: where a sign-in may send the browser afterwards", () => {
  it("keeps a path on this site, with its query", () => {
    expect(safeNext("/c/abc?x=1#top")).toBe("/c/abc?x=1#top");
    expect(safeNext("/")).toBe("/");
  });

  it.each([
    null,
    "",
    "//evil.com",
    "//evil.com/c/1",
    "https://evil.com",
    "https://evil.com/c/1",
    "http:/evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "/\t/evil.com",
    "/%0a/evil.com",
    " /c/1",
    "javascript:alert(1)",
    "evil.com",
    "c/1",
  ])("refuses %j and goes home instead", (raw) => {
    expect(safeNext(raw)).toBe("/");
  });
});

describe("/auth/callback", () => {
  it("exchanges the code for a session, writes its cookies, and goes to `next`", async () => {
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=good-code&next=%2Fc%2Fabc%3Fx%3D1`), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(calls).toEqual([["exchangeCodeForSession", "good-code"]]);
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/c/abc?x=1");
    expect(setCookies(res).some((c) => c.startsWith(`${TOKEN}=live`))).toBe(true);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
  });

  it.each(["//evil.com", "https://evil.com", "https://evil.com/c/1", "/\\evil.com"])("refuses next=%j (open redirect) and goes home", async (next) => {
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=good-code&next=${encodeURIComponent(next)}`), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/");
  });

  it("verifies an email token hash (the email template's token_hash link) the same way", async () => {
    const res = await callbackRoute(get(`${SITE}/auth/callback?token_hash=good-hash&type=magiclink&next=%2Fc%2F1`), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(calls).toEqual([["verifyOtp", { type: "magiclink", token_hash: "good-hash" }]]);
    expect(location(res)).toBe("/c/1");
  });

  it("a bad, used or missing code goes back to the login page with a fixed message code, keeping `next`", async () => {
    for (const query of ["code=used-code&next=%2Fc%2F1", "next=%2Fc%2F1", "token_hash=old&type=magiclink&next=%2Fc%2F1", "error=access_denied&error_description=Email+link+is+invalid&next=%2Fc%2F1"]) {
      const res = await callbackRoute(get(`${SITE}/auth/callback?${query}`), { env: HOSTED, makeAuth: fakeAuth(calls) });
      expect(res.status).toBe(303);
      const to = new URL(location(res)!, SITE);
      expect(to.pathname).toBe("/login");
      expect(to.searchParams.get("error")).toBe("link");
      expect(to.searchParams.get("next")).toBe("/c/1");
      expect(location(res)).not.toMatch(/invalid/i);
    }
  });

  it("does not exist in local mode", async () => {
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=good-code`), { env: {}, makeAuth: fakeAuth(calls) });
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("/auth/login: send a magic link", () => {
  it("asks Supabase to email a link back to NEXT_PUBLIC_SITE_URL's callback with `next`, then says to check the inbox", async () => {
    const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: " Ann@Example.com ", next: "/c/abc" }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(calls).toEqual([["signInWithOtp", { email: "Ann@Example.com", options: { emailRedirectTo: `${SITE}/auth/callback?next=%2Fc%2Fabc` } }]]);
    expect(res.status).toBe(303);
    const to = new URL(location(res)!, SITE);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("sent")).toBe("1");
    expect(to.searchParams.get("next")).toBe("/c/abc");
  });

  it("an unsafe `next` is dropped before it reaches the email link", async () => {
    await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com", next: "//evil.com" }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(calls[0]).toEqual(["signInWithOtp", { email: "ann@example.com", options: { emailRedirectTo: `${SITE}/auth/callback?next=%2F` } }]);
  });

  it("refuses a bad address, a failed send and a missing NEXT_PUBLIC_SITE_URL with fixed message codes", async () => {
    const bad = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "not-an-email" }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(new URL(location(bad)!, SITE).searchParams.get("error")).toBe("email");
    expect(calls).toEqual([]);

    const failed = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com" }), {
      env: HOSTED,
      makeAuth: fakeAuth(calls, { otpError: { name: "AuthApiError", status: 429, message: "rate limit" } }),
    });
    expect(new URL(location(failed)!, SITE).searchParams.get("error")).toBe("send");

    // Supabase's project-wide email quota resets hourly, so "wait a minute" would be wrong.
    const quota = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com" }), {
      env: HOSTED,
      makeAuth: fakeAuth(calls, { otpError: { name: "AuthApiError", status: 429, code: "over_email_send_rate_limit", message: "email rate limit exceeded" } }),
    });
    expect(new URL(location(quota)!, SITE).searchParams.get("error")).toBe("email-limit");
    expect(LOGIN_ERRORS["email-limit"]).toBe("Too many sign-in emails were sent; try again within the hour.");

    const { NEXT_PUBLIC_SITE_URL: _drop, ...noSite } = HOSTED;
    void _drop;
    const unset = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com" }), { env: noSite, makeAuth: fakeAuth(calls) });
    expect(new URL(location(unset)!, SITE).searchParams.get("error")).toBe("config");
  });

  it("refuses a post from another site", async () => {
    const foreign = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com" }, { origin: "https://evil.com" }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(foreign.status).toBe(403);
    const crossSite = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com" }, { "sec-fetch-site": "cross-site" }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(crossSite.status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("invite-only sign-up (SIGNUPS, ALLOWED_EMAILS)", () => {
  const { SIGNUPS: _open, ...INVITE } = HOSTED;
  void _open;
  const listed = { ...INVITE, ALLOWED_EMAILS: " Bob@Example.com , ANN@example.COM ,," };

  it("is invite-only by default: an address not on ALLOWED_EMAILS gets no link and sees the invite-only message", async () => {
    for (const env of [INVITE, { ...INVITE, ALLOWED_EMAILS: "bob@example.com" }, { ...INVITE, SIGNUPS: "invite" }, { ...INVITE, SIGNUPS: "whatever" }]) {
      const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "ann@example.com", next: "/c/1" }), { env, makeAuth: fakeAuth(calls) });
      const to = new URL(location(res)!, SITE);
      expect(to.pathname).toBe("/login");
      expect(to.searchParams.get("error")).toBe("invite");
      expect(to.searchParams.get("next")).toBe("/c/1");
    }
    expect(calls).toEqual([]);
  });

  it("a listed address (any case, spaces around it) gets its link; SIGNUPS=open lets anyone in", async () => {
    const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "Ann@Example.com" }), { env: listed, makeAuth: fakeAuth(calls) });
    expect(new URL(location(res)!, SITE).searchParams.get("sent")).toBe("1");
    const open = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "zed@example.com" }), { env: { ...INVITE, SIGNUPS: " OPEN " }, makeAuth: fakeAuth(calls) });
    expect(new URL(location(open)!, SITE).searchParams.get("sent")).toBe("1");
    expect(calls.map((c) => c[0])).toEqual(["signInWithOtp", "signInWithOtp"]);
  });

  it("the callback signs an unlisted user straight back out (Google, or a link sent before the list changed)", async () => {
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=good-code&next=%2Fc%2F1`), { env: { ...INVITE, ALLOWED_EMAILS: "bob@example.com" }, makeAuth: fakeAuth(calls) });
    expect(calls).toEqual([["exchangeCodeForSession", "good-code"], ["getUser"], ["signOut", { scope: "local" }]]);
    const to = new URL(location(res)!, SITE);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("error")).toBe("invite");
    expect(setCookies(res).some((c) => c.startsWith(`${TOKEN}=;`))).toBe(true);
  });

  it("the callback lets a listed user in", async () => {
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=good-code&next=%2Fc%2F1`), { env: listed, makeAuth: fakeAuth(calls) });
    expect(location(res)).toBe("/c/1");
    expect(calls.map((c) => c[0])).toEqual(["exchangeCodeForSession", "getUser"]);
  });
});

describe("/auth/google", () => {
  it("is off unless NEXT_PUBLIC_AUTH_GOOGLE=1", async () => {
    const res = await googleRoute(form(`${SITE}/auth/google`, { next: "/c/1" }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("when on, sends the browser to Google via Supabase with the PKCE cookie set", async () => {
    const res = await googleRoute(form(`${SITE}/auth/google`, { next: "/c/1" }), { env: { ...HOSTED, NEXT_PUBLIC_AUTH_GOOGLE: "1" }, makeAuth: fakeAuth(calls) });
    expect(calls).toEqual([["signInWithOAuth", { provider: "google", options: { redirectTo: `${SITE}/auth/callback?next=%2Fc%2F1` } }]]);
    expect(res.status).toBe(303);
    expect(location(res)).toBe("https://proj.supabase.test/auth/v1/authorize?provider=google");
    expect(setCookies(res).some((c) => c.startsWith(`${TOKEN}-code-verifier=verifier`))).toBe(true);
  });
});

describe("/auth/sign-out", () => {
  it("signs out, clears the session cookie and goes to the login page", async () => {
    const res = await signOutRoute(form(`${SITE}/auth/sign-out`, {}, { cookie: `${TOKEN}=live` }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(calls).toEqual([["signOut"]]);
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/login");
    expect(setCookies(res).some((c) => c.startsWith(`${TOKEN}=;`) && /Max-Age=0/i.test(c))).toBe(true);
  });

  it("refuses a post from another site", async () => {
    const res = await signOutRoute(form(`${SITE}/auth/sign-out`, {}, { origin: "https://evil.com", cookie: `${TOKEN}=live` }), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("proxy: session refresh and the sign-in wall (hosted only)", () => {
  const ENV_KEYS = ["STUDY_MODE", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("the real proxy does nothing in local mode: no response, no Supabase client, no env needed", async () => {
    for (const mode of [undefined, "local", "LOCAL"]) {
      if (mode === undefined) delete process.env.STUDY_MODE;
      else process.env.STUDY_MODE = mode;
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      expect(await proxy(page("/c/abc"))).toBeUndefined();
      expect(await proxy(page("/api/c/abc/prep"))).toBeUndefined();
    }
  });

  it("authProxy is a no-op locally and never builds an auth client", async () => {
    const makeAuth = vi.fn(fakeAuth(calls));
    expect(await authProxy(page("/c/abc"), { env: {}, makeAuth })).toBeUndefined();
    expect(makeAuth).not.toHaveBeenCalled();
  });

  it("a hosted page without a session redirects to /login?next=<path and query>", async () => {
    for (const cookie of [undefined, "revoked"]) {
      const res = await authProxy(page("/c/abc/m/2?tab=key", cookie), { env: HOSTED, makeAuth: fakeAuth(calls) });
      expect(res?.status).toBe(307);
      const to = new URL(res!.headers.get("location")!);
      expect(to.origin).toBe(SITE);
      expect(to.pathname).toBe("/login");
      expect(to.searchParams.get("next")).toBe("/c/abc/m/2?tab=key");
      if (cookie === "revoked") expect(setCookies(res!).some((c) => c.startsWith(`${TOKEN}=;`))).toBe(true);
    }
    const home = await authProxy(page("/"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(new URL(home!.headers.get("location")!).pathname).toBe("/login");
  });

  it("API routes are not redirected: they pass through and answer 401 themselves", async () => {
    const res = await authProxy(page("/api/c/abc/prep"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(res?.status).toBe(200);
    expect(res?.headers.get("location")).toBeNull();
    expect(res?.headers.get("x-middleware-next")).toBe("1");
  });

  it("the login page and the auth routes are open without a session", async () => {
    for (const path of ["/login", "/login?next=%2Fc%2F1", "/auth/callback?code=x", "/auth/login", "/auth/sign-out"]) {
      const res = await authProxy(page(path), { env: HOSTED, makeAuth: fakeAuth(calls) });
      expect(res?.headers.get("location") ?? null).toBeNull();
    }
  });

  it("a signed-in page passes; a refreshed session's cookies go to the browser and to the page render", async () => {
    const live = await authProxy(page("/c/abc", "live"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(live?.headers.get("x-middleware-next")).toBe("1");
    expect(setCookies(live!)).toEqual([]);

    const stale = await authProxy(page("/c/abc", "stale"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(stale?.headers.get("x-middleware-next")).toBe("1");
    expect(setCookies(stale!).some((c) => c.startsWith(`${TOKEN}=live`))).toBe(true);
    expect(stale?.headers.get("cache-control")).toMatch(/no-store/);
    // The refreshed token is handed on as the request's cookie, so the page's own Supabase calls see the new session.
    expect(stale?.headers.get("x-middleware-request-cookie")).toContain(`${TOKEN}=live`);
  });

  it("a signed-in visit to /login goes on to `next` (safe paths only)", async () => {
    const res = await authProxy(page("/login?next=%2Fc%2F1", "live"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(new URL(res!.headers.get("location")!).pathname).toBe("/c/1");
    const evil = await authProxy(page("/login?next=%2F%2Fevil.com", "live"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(new URL(evil!.headers.get("location")!).href).toBe(`${SITE}/`);
  });

  it("when Supabase Auth cannot be reached, the page is not sent to /login (it shows its own error)", async () => {
    const res = await authProxy(page("/c/abc", "down"), { env: HOSTED, makeAuth: fakeAuth(calls) });
    expect(res?.headers.get("location") ?? null).toBeNull();
  });
});

describe("hosted store context: the session's user scopes the store", () => {
  it("getUser is the id of the session's user; no session is null; refreshed cookies are written back", async () => {
    const written: unknown[] = [];
    const make = (cookie?: string) =>
      hostedContext(() => (cookie ? [{ name: TOKEN, value: cookie }] : []), HOSTED, {
        userClient: (jar) => ({ auth: fakeAuth(calls)(jar) }) as never,
        writeCookies: async (list) => {
          written.push(...list.map((c) => [c.name, c.value]));
        },
      });
    expect(await make("live").getUser()).toBe(A);
    expect(await make().getUser()).toBeNull();
    expect(await make("stale").getUser()).toBe(A);
    expect(written).toContainEqual([TOKEN, "live"]);
    await expect(make("down").getUser()).rejects.toThrow(/Supabase auth/);
  });
});
