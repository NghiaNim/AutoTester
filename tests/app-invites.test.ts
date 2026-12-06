import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { adminAddRoute, adminPage, adminRemoveRoute } from "@/lib/app/admin";
import { callbackRoute, sendLinkRoute } from "@/lib/app/auth";
import type { AuthApi, CookieJar, MakeAuth } from "@/lib/app/auth";
import { authProxy } from "@/lib/app/auth-proxy";
import { MAX_CAP_USD } from "@/lib/app/admin";
import { inviteCap, isAdmin, mayUse, normalEmail, supabaseInviteBook } from "@/lib/app/invites";
import type { Invite, InviteBook, SignedUpUser } from "@/lib/app/invites";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HOST = "study.example.com";
const SITE = `https://${HOST}`;
const TOKEN = "sb-test-auth-token";
const OWNER = "owner@example.com";
/** Invite-only (the default: no SIGNUPS), with the owner as the one admin. */
const ENV = {
  STUDY_MODE: "hosted",
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  NEXT_PUBLIC_SITE_URL: SITE,
  ADMIN_EMAILS: " Owner@Example.com ,, ",
};

type Call = [string, ...unknown[]];
let calls: Call[];
beforeEach(() => {
  calls = [];
});

/**
 * A scripted auth client whose session (TOKEN cookie "live") belongs to `email`, confirmed unless `confirmed: false`.
 * `userError` makes getUser fail as Auth would when it cannot be reached. Records every call in `calls`.
 */
function fakeAuth(email: string, opts: { confirmed?: boolean; userError?: { name: string; status: number; message: string } } = {}): MakeAuth {
  return (jar: CookieJar): AuthApi => {
    let current: string | undefined;
    const token = () => current ?? jar.getAll().find((c) => c.name === TOKEN)?.value;
    const write = (value: string, maxAge?: number) => {
      current = value;
      jar.setAll([{ name: TOKEN, value, options: { path: "/", maxAge } }], {});
    };
    const missing = { name: "AuthSessionMissingError", status: 400, message: "Auth session missing!" };
    return {
      async getClaims() {
        calls.push(["getClaims"]);
        return token() === "live" ? { data: { claims: { sub: A, email } }, error: null } : { data: null, error: null };
      },
      async getUser() {
        calls.push(["getUser"]);
        if (opts.userError) return { data: { user: null }, error: opts.userError };
        const confirmed = opts.confirmed === false ? null : "2026-12-01T00:00:00Z";
        return token() === "live" ? { data: { user: { id: A, email, email_confirmed_at: confirmed } }, error: null } : { data: { user: null }, error: missing };
      },
      async signInWithOtp(c) {
        calls.push(["signInWithOtp", c]);
        return { error: null };
      },
      async signInWithOAuth(c) {
        calls.push(["signInWithOAuth", c]);
        return { data: { url: "https://google.test" }, error: null };
      },
      async exchangeCodeForSession(code) {
        calls.push(["exchangeCodeForSession", code]);
        write("live");
        return { error: null };
      },
      async verifyOtp(p) {
        calls.push(["verifyOtp", p]);
        write("live");
        return { error: null };
      },
      async signOut(o) {
        calls.push(["signOut", o]);
        write("", 0);
        return { error: null };
      },
    };
  };
}

/** An in-memory invite book; `down` makes every call throw (the database cannot be reached). */
function fakeBook(emails: string[] = [], opts: { down?: boolean; users?: SignedUpUser[] } = {}) {
  const rows = new Map<string, Invite>(emails.map((e) => [e, { email: e, note: null, capUsd: null, invitedBy: OWNER, createdAt: "2026-12-01T00:00:00Z" }]));
  const log: Call[] = [];
  const guard = () => {
    if (opts.down) throw new Error("database unreachable");
  };
  const book: InviteBook = {
    async invited(email) {
      log.push(["invited", email]);
      guard();
      return rows.has(email);
    },
    async list() {
      guard();
      return [...rows.values()];
    },
    async add(invite) {
      log.push(["add", invite]);
      guard();
      rows.set(invite.email, { ...invite, createdAt: "2026-12-06T00:00:00Z" });
    },
    async remove(email) {
      log.push(["remove", email]);
      guard();
      rows.delete(email);
    },
    async users() {
      guard();
      return opts.users ?? [];
    },
    async dropIfUnused(uid) {
      log.push(["dropIfUnused", uid]);
      guard();
      return true;
    },
  };
  return { book, rows, log };
}

const form = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { host: HOST, origin: SITE, "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
const live = { cookie: `${TOKEN}=live` };
const get = (url: string) => new Request(url, { headers: { host: HOST } });
const page = (path: string, cookie?: string) => new NextRequest(`${SITE}${path}`, { headers: { host: HOST, ...(cookie ? { cookie: `${TOKEN}=${cookie}` } : {}) } });
const location = (res: Response) => res.headers.get("location");
const to = (res: Response) => new URL(location(res)!, SITE);
const cleared = (res: Response) => res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN}=;`));

describe("who may use the app", () => {
  it("admins come from ADMIN_EMAILS only, in any case", () => {
    expect(isAdmin(ENV, "OWNER@example.com")).toBe(true);
    expect(isAdmin(ENV, "bob@example.com")).toBe(false);
    expect(isAdmin({ ...ENV, ADMIN_EMAILS: "" }, OWNER)).toBe(false);
    expect(isAdmin(ENV, "")).toBe(false);
  });

  it("admins, ALLOWED_EMAILS and invited addresses may; nobody else (the book is asked only when needed)", async () => {
    const { book, log } = fakeBook(["bob@example.com"]);
    const env = { ...ENV, ALLOWED_EMAILS: "boot@example.com" };
    expect(await mayUse(env, "Owner@example.com", () => book)).toBe(true);
    expect(await mayUse(env, "boot@example.com", () => book)).toBe(true);
    expect(log).toEqual([]);
    expect(await mayUse(env, " Bob@Example.com ", () => book)).toBe(true);
    expect(await mayUse(env, "eve@example.com", () => book)).toBe(false);
    expect(await mayUse(env, "eve@example.com", () => null)).toBe(false);
    expect(await mayUse({ ...env, SIGNUPS: "open" }, "eve@example.com", () => book)).toBe(true);
  });

  it("normalEmail lowercases a valid address and refuses anything else", () => {
    expect(normalEmail("  Bob@Example.COM ")).toBe("bob@example.com");
    for (const bad of ["", "bob", "bob@", "@x.com", "a b@x.com", "bob@example", `${"a".repeat(250)}@x.com`]) expect(normalEmail(bad), bad).toBeNull();
  });
});

describe("signing in while invite-only", () => {
  it("a non-invited address is refused before any Supabase auth call, with the invite-only message", async () => {
    const { book } = fakeBook(["bob@example.com"]);
    const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "eve@example.com", next: "/c/1" }), { env: ENV, makeAuth: fakeAuth("x"), invites: () => book });
    expect(to(res).searchParams.get("error")).toBe("invite");
    expect(to(res).searchParams.get("next")).toBe("/c/1");
    expect(calls).toEqual([]);
  });

  it("an invited address gets its link (any case)", async () => {
    const { book, log } = fakeBook(["bob@example.com"]);
    const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "Bob@Example.com" }), { env: ENV, makeAuth: fakeAuth("x"), invites: () => book });
    expect(to(res).searchParams.get("sent")).toBe("1");
    expect(log).toEqual([["invited", "bob@example.com"]]);
    expect(calls.map((c) => c[0])).toEqual(["signInWithOtp"]);
  });

  it("an admin gets a link without an invite row", async () => {
    const { book } = fakeBook([]);
    const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: OWNER }), { env: ENV, makeAuth: fakeAuth("x"), invites: () => book });
    expect(to(res).searchParams.get("sent")).toBe("1");
  });

  it("when the invite list cannot be read, no link is sent and the page says to try again", async () => {
    const { book } = fakeBook([], { down: true });
    const res = await sendLinkRoute(form(`${SITE}/auth/login`, { email: "bob@example.com" }), { env: ENV, makeAuth: fakeAuth("x"), invites: () => book });
    expect(to(res).searchParams.get("error")).toBe("check");
    expect(calls).toEqual([]);
  });

  it("the Google callback signs a non-invited user out and deletes the just-made account if it holds nothing", async () => {
    const { book, log } = fakeBook(["bob@example.com"]);
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=c&next=%2Fc%2F1`), { env: ENV, makeAuth: fakeAuth("eve@example.com"), invites: () => book });
    expect(calls.map((c) => c[0])).toEqual(["exchangeCodeForSession", "getUser", "signOut"]);
    expect(to(res).pathname).toBe("/login");
    expect(to(res).searchParams.get("error")).toBe("invite");
    expect(cleared(res)).toBe(true);
    expect(log).toContainEqual(["dropIfUnused", A]);
  });

  it("the callback lets an invited user (and an admin) in", async () => {
    const { book, log } = fakeBook(["bob@example.com"]);
    const bob = await callbackRoute(get(`${SITE}/auth/callback?code=c&next=%2Fc%2F1`), { env: ENV, makeAuth: fakeAuth("Bob@example.com"), invites: () => book });
    expect(location(bob)).toBe("/c/1");
    const owner = await callbackRoute(get(`${SITE}/auth/callback?token_hash=h&type=magiclink`), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(location(owner)).toBe("/");
    expect(log.some((c) => c[0] === "dropIfUnused")).toBe(false);
  });
});

describe("only confirmed emails count", () => {
  it("the callback refuses an invited user whose email is not confirmed", async () => {
    const { book } = fakeBook(["bob@example.com"]);
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=c`), { env: ENV, makeAuth: fakeAuth("bob@example.com", { confirmed: false }), invites: () => book });
    expect(to(res).searchParams.get("error")).toBe("invite");
    expect(cleared(res)).toBe(true);
  });

  it("the proxy signs out an unconfirmed invited user, and an unconfirmed admin address is not an admin", async () => {
    const { book } = fakeBook(["bob@example.com"]);
    const bob = await authProxy(page("/c/abc", "live"), { env: ENV, makeAuth: fakeAuth("bob@example.com", { confirmed: false }), invites: () => book });
    expect(new URL(bob!.headers.get("location")!).searchParams.get("error")).toBe("invite");
    expect(cleared(bob!)).toBe(true);
    const owner = await adminAddRoute(form(`${SITE}/api/admin/invites`, { email: "eve@example.com" }, live), { env: ENV, makeAuth: fakeAuth(OWNER, { confirmed: false }), invites: () => book });
    expect(owner.status).toBe(404);
    const adminPageReq = await authProxy(page("/admin", "live"), { env: ENV, makeAuth: fakeAuth(OWNER, { confirmed: false }), invites: () => book });
    expect(adminPageReq?.headers.get("x-middleware-next")).toBeNull();
  });

  it("a callback whose getUser fails says to try again, not invite-only", async () => {
    const { book } = fakeBook(["bob@example.com"]);
    const down = { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" };
    const res = await callbackRoute(get(`${SITE}/auth/callback?code=c`), { env: ENV, makeAuth: fakeAuth("bob@example.com", { userError: down }), invites: () => book });
    expect(to(res).searchParams.get("error")).toBe("check");
  });
});

describe("revocation and the admin wall in the proxy", () => {
  it("a user whose invite was removed is signed out on their next page request and sent to the invite-only message", async () => {
    const { book } = fakeBook([]);
    const res = await authProxy(page("/c/abc", "live"), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
    expect(res?.status).toBe(307);
    const where = new URL(res!.headers.get("location")!);
    expect(where.pathname).toBe("/login");
    expect(where.searchParams.get("error")).toBe("invite");
    expect(cleared(res!)).toBe(true);
    expect(calls).toContainEqual(["signOut", { scope: "local" }]);
  });

  it("a removed user's API request is refused (403) and signed out", async () => {
    const { book } = fakeBook([]);
    const res = await authProxy(page("/api/c/abc/prep", "live"), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
    expect(res?.status).toBe(403);
    expect(await res!.text()).toMatch(/invite-only/);
    expect(cleared(res!)).toBe(true);
  });

  it("an invited user and an admin pass; the book is read once per request", async () => {
    const { book, log } = fakeBook(["bob@example.com"]);
    const bob = await authProxy(page("/c/abc", "live"), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
    expect(bob?.headers.get("x-middleware-next")).toBe("1");
    expect(log).toEqual([["invited", "bob@example.com"]]);
    const owner = await authProxy(page("/c/abc", "live"), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(owner?.headers.get("x-middleware-next")).toBe("1");
    expect(calls.some((c) => c[0] === "signOut")).toBe(false);
  });

  it("when the invite list cannot be read, the request is refused (503) but the user stays signed in", async () => {
    const { book } = fakeBook([], { down: true });
    const res = await authProxy(page("/c/abc", "live"), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
    expect(res?.status).toBe(503);
    expect(cleared(res!)).toBe(false);
  });

  it("/admin is a 404 for anyone but an admin, and opens for an admin", async () => {
    const { book } = fakeBook(["bob@example.com"]);
    for (const path of ["/admin", "/api/admin/invites"]) {
      const bob = await authProxy(page(path, "live"), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
      expect(bob?.status, path).toBe(404);
      const nobody = await authProxy(page(path), { env: ENV, makeAuth: fakeAuth("x"), invites: () => book });
      expect(nobody?.status, path).toBe(404);
    }
    const owner = await authProxy(page("/admin", "live"), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(owner?.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("/api/admin/invites: add and remove (admins only)", () => {
  const add = (fields: Record<string, string>, headers: Record<string, string> = live) => form(`${SITE}/api/admin/invites`, fields, headers);

  it("is a 404 for a signed-in non-admin and for no session, and changes nothing", async () => {
    const { book, log } = fakeBook();
    const bob = await adminAddRoute(add({ email: "eve@example.com" }), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
    expect(bob.status).toBe(404);
    const nobody = await adminAddRoute(add({ email: "eve@example.com" }, {}), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(nobody.status).toBe(404);
    const remove = await adminRemoveRoute(form(`${SITE}/api/admin/invites/remove`, { email: "eve@example.com" }, live), { env: ENV, makeAuth: fakeAuth("bob@example.com"), invites: () => book });
    expect(remove.status).toBe(404);
    expect(log).toEqual([]);
  });

  it("an admin adds an invite (lowercased, with a note and a cap override) and goes back to /admin", async () => {
    const { book, rows } = fakeBook();
    const res = await adminAddRoute(add({ email: "  Eve@Example.com ", note: " study group ", cap: "12.5" }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(res.status).toBe(303);
    expect(to(res).pathname).toBe("/admin");
    expect(to(res).searchParams.get("ok")).toBe("added");
    expect(rows.get("eve@example.com")).toMatchObject({ email: "eve@example.com", note: "study group", capUsd: 12.5, invitedBy: OWNER });
  });

  it("accepts a cap of exactly $500", async () => {
    const { book, rows } = fakeBook();
    await adminAddRoute(add({ email: "eve@example.com", cap: "500" }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(rows.get("eve@example.com")?.capUsd).toBe(500);
  });

  it("removing an invite for an address ADMIN_EMAILS or ALLOWED_EMAILS also lets in says it does not sign them out", async () => {
    const env = { ...ENV, ALLOWED_EMAILS: "boot@example.com" };
    const { book } = fakeBook(["boot@example.com", "eve@example.com"]);
    const boot = await adminRemoveRoute(form(`${SITE}/api/admin/invites/remove`, { email: "boot@example.com" }, live), { env, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(to(boot).searchParams.get("ok")).toBe("removed_env");
    const eve = await adminRemoveRoute(form(`${SITE}/api/admin/invites/remove`, { email: "eve@example.com" }, live), { env, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(to(eve).searchParams.get("ok")).toBe("removed");
  });

  it("an empty note and cap are stored as none", async () => {
    const { book, rows } = fakeBook();
    await adminAddRoute(add({ email: "eve@example.com", note: "  ", cap: "" }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(rows.get("eve@example.com")).toMatchObject({ note: null, capUsd: null });
  });

  it("refuses an invalid email or cap with a fixed message code and adds nothing", async () => {
    const { book, log } = fakeBook();
    for (const email of ["", "eve", "eve@", "a b@x.com"]) {
      const res = await adminAddRoute(add({ email }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
      expect(to(res).searchParams.get("error"), email).toBe("email");
    }
    expect(MAX_CAP_USD).toBe(500);
    for (const cap of ["0", "-1", "abc", "1e9", "Infinity", "500.01"]) {
      const res = await adminAddRoute(add({ email: "eve@example.com", cap }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
      expect(to(res).searchParams.get("error"), cap).toBe("cap");
    }
    expect(log).toEqual([]);
  });

  it("an admin removes an invite", async () => {
    const { book, rows } = fakeBook(["eve@example.com"]);
    const res = await adminRemoveRoute(form(`${SITE}/api/admin/invites/remove`, { email: "EVE@example.com" }, live), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(to(res).searchParams.get("ok")).toBe("removed");
    expect(rows.has("eve@example.com")).toBe(false);
  });

  it("refuses a post from another site, and a GET is not a route", async () => {
    const { book, log } = fakeBook();
    const res = await adminAddRoute(add({ email: "eve@example.com" }, { ...live, origin: "https://evil.com" }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(res.status).toBe(403);
    const cross = await adminRemoveRoute(form(`${SITE}/api/admin/invites/remove`, { email: "eve@example.com" }, { ...live, "sec-fetch-site": "cross-site" }), { env: ENV, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(cross.status).toBe(403);
    expect(log).toEqual([]);
    const route = await import("@/app/api/admin/invites/route");
    expect(Object.keys(route)).not.toContain("GET");
  });

  it("does not exist in local mode", async () => {
    const { book } = fakeBook();
    const res = await adminAddRoute(add({ email: "eve@example.com" }), { env: {}, makeAuth: fakeAuth(OWNER), invites: () => book });
    expect(res.status).toBe(404);
  });
});

describe("the /admin page's data", () => {
  it("is null for a non-admin; for an admin lists invites, signed-up users and the invite message", async () => {
    const users: SignedUpUser[] = [{ id: A, email: "bob@example.com", createdAt: "2026-12-02T00:00:00Z", lastSignInAt: null, spentUsd: 1.25 }];
    const { book } = fakeBook(["bob@example.com"], { users });
    expect(await adminPage(ENV, "bob@example.com", () => book)).toBeNull();
    const data = await adminPage(ENV, OWNER, () => book);
    expect(data?.invites.map((i) => i.email)).toEqual(["bob@example.com"]);
    expect(data?.users).toEqual(users);
    expect(data?.grantedBy("owner@example.com")).toBe("admin");
    expect(data?.grantedBy("bob@example.com")).toBeNull();
    expect((await adminPage({ ...ENV, ALLOWED_EMAILS: "Boot@example.com" }, OWNER, () => book))?.grantedBy("boot@example.com")).toBe("allowed");
    expect(data?.message("bob@example.com")).toBe(`You're invited to Mock Test Studio: open ${SITE}/login and sign in with bob@example.com.`);
  });
});

describe("0002_invites.sql (static checks)", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/0002_invites.sql"), "utf8")
    .replace(/--.*$/gm, "")
    .toLowerCase();

  it("creates invites keyed by the lowercased email, with note, cap override, inviter and time", () => {
    const table = sql.match(/create table public\.invites \(([\s\S]*?)\n\);/)?.[1] ?? "";
    expect(table).toMatch(/email_lower text primary key/);
    expect(table).toMatch(/note text/);
    expect(table).toMatch(/cap_usd numeric/);
    expect(table).toMatch(/check \(cap_usd is null or \(cap_usd > 0 and cap_usd <= 500\)\)/);
    expect(table).toMatch(/invited_by text/);
    expect(table).toMatch(/created_at timestamptz not null default now\(\)/);
  });

  it("keeps invites service-only: RLS on, no policies, everything revoked from anon and authenticated", () => {
    expect(sql).toMatch(/alter table public\.invites enable row level security/);
    expect(sql).not.toMatch(/create policy/);
    expect(sql).toMatch(/revoke all on public\.invites from anon, authenticated/);
  });

  it("gives the worker the cap override by user id, callable by the service role only", () => {
    expect(sql).toMatch(/create or replace function public\.invite_cap_for_user\(u uuid\)/);
    expect(sql).toMatch(/revoke all on function public\.invite_cap_for_user\(uuid\) from public, anon, authenticated/);
    expect(sql).toMatch(/grant execute on function public\.invite_cap_for_user\(uuid\) to service_role/);
  });
});

describe("inviteCap: the cap override read through invite_cap_for_user", () => {
  const db = (answer: { data: unknown; error: { message: string } | null }, log: unknown[] = []) =>
    ({ rpc: async (fn: string, args: unknown) => (log.push([fn, args]), answer) }) as unknown as Parameters<typeof inviteCap>[0];

  it("is the positive number the function returns, else null; an error throws", async () => {
    const log: unknown[] = [];
    expect(await inviteCap(db({ data: "12.5", error: null }, log), A)).toBe(12.5);
    expect(log).toEqual([["invite_cap_for_user", { u: A }]]);
    for (const data of [null, undefined, 0, -1, "abc"]) expect(await inviteCap(db({ data, error: null }), A)).toBeNull();
    await expect(inviteCap(db({ data: null, error: { message: "boom" } }), A)).rejects.toThrow(/boom/);
  });

  it("is null when the function does not exist yet (0002 not applied), so paid steps keep working", async () => {
    for (const code of ["PGRST202", "42883"]) {
      expect(await inviteCap(db({ data: null, error: { message: "Could not find the function", code } as { message: string } }), A), code).toBeNull();
    }
  });

  it("clamps an override above $500 to $500", async () => {
    expect(await inviteCap(db({ data: 900, error: null }), A)).toBe(500);
  });
});

describe("dropIfUnused: deletes only a fresh, empty account", () => {
  const NOW = new Date("2026-12-06T12:00:00Z");
  function fakeDb(rows: { courses?: number; jobs?: number }, createdAt: string) {
    const log: unknown[][] = [];
    const db = {
      from: (table: "courses" | "jobs") => ({
        select: () => ({
          eq: (_c: string, uid: string) => ({
            limit: async () => (log.push(["select", table, uid]), { data: Array.from({ length: rows[table] ?? 0 }, () => ({ id: "x" })), error: null }),
          }),
        }),
      }),
      rpc: async (fn: string, args: unknown) => (log.push(["rpc", fn, args]), { data: null, error: null }),
      auth: {
        admin: {
          getUserById: async (id: string) => ({ data: { user: { id, created_at: createdAt } }, error: null }),
          deleteUser: async (id: string) => (log.push(["deleteUser", id]), { data: null, error: null }),
        },
      },
    };
    return { db: db as unknown as Parameters<typeof supabaseInviteBook>[0], log };
  }
  const fresh = "2026-12-06T11:55:00Z";
  const deleted = (log: unknown[][]) => log.some((c) => c[0] === "deleteUser");

  it("keeps an account with a course", async () => {
    const { db, log } = fakeDb({ courses: 1 }, fresh);
    expect(await supabaseInviteBook(db, { now: () => NOW }).dropIfUnused(A)).toBe(false);
    expect(deleted(log)).toBe(false);
  });

  it("keeps an account with a job", async () => {
    const { db, log } = fakeDb({ jobs: 1 }, fresh);
    expect(await supabaseInviteBook(db, { now: () => NOW }).dropIfUnused(A)).toBe(false);
    expect(deleted(log)).toBe(false);
  });

  it("deletes an empty account made in the last 10 minutes, keeping its spend in the ledger first", async () => {
    const { db, log } = fakeDb({}, fresh);
    expect(await supabaseInviteBook(db, { now: () => NOW }).dropIfUnused(A)).toBe(true);
    const ledger = log.findIndex((c) => c[1] === "record_spend_ledger");
    const del = log.findIndex((c) => c[0] === "deleteUser");
    expect(ledger).toBeGreaterThanOrEqual(0);
    expect(del).toBeGreaterThan(ledger);
    expect(log[del]).toEqual(["deleteUser", A]);
  });

  it("keeps an empty account older than 10 minutes", async () => {
    const { db, log } = fakeDb({}, "2026-12-06T11:49:00Z");
    expect(await supabaseInviteBook(db, { now: () => NOW }).dropIfUnused(A)).toBe(false);
    expect(deleted(log)).toBe(false);
  });
});
