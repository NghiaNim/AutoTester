import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { accountPage, deleteDataRoute, supabaseAccountAdmin } from "@/lib/app/account";
import type { AccountAdmin } from "@/lib/app/account";
import type { AuthApi, CookieJar, MakeAuth } from "@/lib/app/auth";
import type { HostedContext } from "@/lib/app/store/supabase";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const HOST = "study.example.com";
const SITE = `https://${HOST}`;
const TOKEN = "sb-test-auth-token";
const HOSTED = {
  STUDY_MODE: "hosted",
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  NEXT_PUBLIC_SITE_URL: SITE,
  SUPABASE_KEY: "service",
};

type Call = [string, ...unknown[]];
let calls: Call[];
beforeEach(() => {
  calls = [];
});

/** Session from the TOKEN cookie: "live" is user A, "down" means Auth cannot be reached, anything else is signed out. */
function fakeAuth(): MakeAuth {
  return (jar: CookieJar): AuthApi => {
    const token = () => jar.getAll().find((c) => c.name === TOKEN)?.value;
    const no = async () => {
      throw new Error("not used");
    };
    return {
      getClaims: no,
      async getUser() {
        calls.push(["getUser"]);
        const t = token();
        if (t === "live") return { data: { user: { id: A, email: "ann@example.com" } }, error: null };
        if (t === "down") return { data: { user: null }, error: { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" } };
        return { data: { user: null }, error: { name: "AuthSessionMissingError", status: 400, message: "Auth session missing!" } };
      },
      signInWithOtp: no,
      signInWithOAuth: no,
      exchangeCodeForSession: no,
      verifyOtp: no,
      async signOut(options?: { scope?: string }) {
        calls.push(["signOut", options?.scope]);
        jar.setAll([{ name: TOKEN, value: "", options: { path: "/", maxAge: 0 } }], {});
        return { error: null };
      },
    } as AuthApi;
  };
}

function fakeAdmin(opts: { running?: boolean; objects?: string[]; failRows?: boolean } = {}): AccountAdmin {
  return {
    async cancelQueued(uid) {
      calls.push(["cancelQueued", uid]);
      return 1;
    },
    async runningJob(uid) {
      calls.push(["runningJob", uid]);
      return opts.running ?? false;
    },
    async listObjects(uid) {
      calls.push(["listObjects", uid]);
      return opts.objects ?? [`${uid}/${C1}/course.json`];
    },
    async removeObjects(names) {
      calls.push(["removeObjects", names]);
    },
    async deleteRows(uid) {
      calls.push(["deleteRows", uid]);
      if (opts.failRows) throw new Error("db down");
    },
    async requestCacheDelete(uid) {
      calls.push(["requestCacheDelete", uid]);
    },
    async deleteAuthUser(uid) {
      calls.push(["deleteAuthUser", uid]);
    },
  };
}

const post = (fields: Record<string, string>, cookie: string | null = "live", headers: Record<string, string> = {}) =>
  new Request(`${SITE}/api/account/delete`, {
    method: "POST",
    headers: { host: HOST, origin: SITE, "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie: `${TOKEN}=${cookie}` } : {}), ...headers },
    body: new URLSearchParams(fields).toString(),
  });

const deps = (admin: AccountAdmin, env: Record<string, string> = HOSTED) => ({ env, makeAuth: fakeAuth(), admin: () => admin });

describe("POST /api/account/delete", () => {
  it("cancels queued jobs, deletes storage, then rows, then asks the worker to drop the cache, then deletes the auth user, and signs out this browser", async () => {
    const res = await deleteDataRoute(post({ confirm: "delete" }), deps(fakeAdmin()));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/deleted");
    expect(calls.map((c) => c[0])).toEqual(["getUser", "cancelQueued", "runningJob", "listObjects", "removeObjects", "deleteRows", "requestCacheDelete", "deleteAuthUser", "signOut"]);
    for (const c of calls.slice(1, -1)) expect(c[1] === A || Array.isArray(c[1])).toBe(true);
    // The user is gone, so a global sign-out call would fail at Auth; the local scope only clears this browser's session.
    expect(calls.at(-1)).toEqual(["signOut", "local"]);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN}=;`))).toBe(true);
  });

  it("refuses with 409 only while a job is running (queued ones were cancelled), and deletes nothing", async () => {
    const res = await deleteDataRoute(post({ confirm: "delete" }), deps(fakeAdmin({ running: true })));
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/wait for it to finish/i);
    expect(calls.map((c) => c[0])).toEqual(["getUser", "cancelQueued", "runningJob"]);
  });

  it("needs the word typed: anything else goes back to /account and deletes nothing", async () => {
    for (const confirm of ["", "yes", "delet", "delete everything"]) {
      calls = [];
      const res = await deleteDataRoute(post({ confirm }), deps(fakeAdmin()));
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/account?error=confirm");
      expect(calls.map((c) => c[0])).toEqual(["getUser"]);
    }
  });

  it("accepts the word with spaces or capitals", async () => {
    const res = await deleteDataRoute(post({ confirm: "  Delete " }), deps(fakeAdmin()));
    expect(res.headers.get("location")).toBe("/auth/deleted");
  });

  it("never removes an object outside the user's own prefix", async () => {
    const objects = [`${A}/${C1}/a.pdf`, `${B}/${C1}/b.pdf`, `${A}x/c.pdf`, `${A}/../${B}/d.pdf`];
    await deleteDataRoute(post({ confirm: "delete" }), deps(fakeAdmin({ objects })));
    const removed = calls.filter((c) => c[0] === "removeObjects").flatMap((c) => c[1] as string[]);
    expect(removed).toEqual([`${A}/${C1}/a.pdf`]);
  });

  it("removes objects in batches", async () => {
    const objects = Array.from({ length: 250 }, (_, i) => `${A}/${C1}/f${i}.json`);
    await deleteDataRoute(post({ confirm: "delete" }), deps(fakeAdmin({ objects })));
    const batches = calls.filter((c) => c[0] === "removeObjects").map((c) => (c[1] as string[]).length);
    expect(batches.reduce((a, b) => a + b, 0)).toBe(250);
    expect(Math.max(...batches)).toBeLessThanOrEqual(100);
  });

  it("stops before the auth user when a step fails, so the user can try again", async () => {
    const res = await deleteDataRoute(post({ confirm: "delete" }), deps(fakeAdmin({ failRows: true })));
    expect(res.status).toBe(500);
    expect(calls.map((c) => c[0])).not.toContain("deleteAuthUser");
    expect(calls.map((c) => c[0])).not.toContain("signOut");
  });

  it("answers 401 without a session and 503 when the session cannot be checked", async () => {
    expect((await deleteDataRoute(post({ confirm: "delete" }, null), deps(fakeAdmin()))).status).toBe(401);
    expect((await deleteDataRoute(post({ confirm: "delete" }, "down"), deps(fakeAdmin()))).status).toBe(503);
    expect(calls.map((c) => c[0])).toEqual(["getUser", "getUser"]);
  });

  it("refuses a post from another site", async () => {
    const res = await deleteDataRoute(post({ confirm: "delete" }, "live", { origin: "https://evil.example" }), deps(fakeAdmin()));
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("is not there in local mode", async () => {
    const res = await deleteDataRoute(post({ confirm: "delete" }), deps(fakeAdmin(), {} as Record<string, string>));
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });
});

// ---------- the real service-side admin over a fake Supabase client ----------

type Tables = Record<string, Record<string, unknown>[]>;

/** Just enough of SupabaseClient for supabaseAccountAdmin: storage list/remove (one folder level, paged), table select/delete/insert, auth.admin.deleteUser. */
function fakeDb(objects: Set<string>, tables: Tables, log: string[]) {
  const query = (table: string) => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = [];
    let op: "select" | "delete" | "update" = "select";
    let patch: Record<string, unknown> = {};
    let limit = Infinity;
    const rows = () => (tables[table] ??= []);
    const run = async () => {
      if (op === "update") {
        const hit = rows().filter((r) => filters.every((f) => f(r)));
        log.push(`update ${table} ${hit.length}`);
        hit.forEach((r) => Object.assign(r, patch));
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      if (op === "delete") {
        log.push(`delete ${table}`);
        tables[table] = rows().filter((r) => !filters.every((f) => f(r)));
        return { data: null, error: null };
      }
      return { data: rows().filter((r) => filters.every((f) => f(r))).slice(0, limit), error: null };
    };
    const builder = {
      select: () => builder,
      delete: () => {
        op = "delete";
        return builder;
      },
      update: (p: Record<string, unknown>) => {
        op = "update";
        patch = p;
        return builder;
      },
      eq: (col: string, v: unknown) => {
        filters.push((r) => r[col] === v);
        return builder;
      },
      in: (col: string, vs: unknown[]) => {
        filters.push((r) => vs.includes(r[col]));
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limit = n;
        return builder;
      },
      insert: async (row: Record<string, unknown>) => {
        log.push(`insert ${table}`);
        rows().push(row);
        return { error: null };
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => run().then(resolve, reject),
    };
    return builder;
  };
  return {
    from: query,
    async rpc(fn: string, args: Record<string, unknown>) {
      log.push(`rpc ${fn} ${JSON.stringify(args)}`);
      return { data: null, error: null };
    },
    storage: {
      from: (bucket: string) => ({
        async list(folder: string, o: { limit: number; offset: number }) {
          expect(bucket).toBe("courses");
          const level = new Map<string, boolean>();
          for (const name of objects) {
            if (!name.startsWith(`${folder}/`)) continue;
            const rest = name.slice(folder.length + 1);
            const [first, ...more] = rest.split("/");
            level.set(first, more.length > 0 || level.get(first) === true);
          }
          const items = [...level.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, isFolder]) => ({ name, id: isFolder ? null : `id-${name}` }));
          return { data: items.slice(o.offset, o.offset + o.limit), error: null };
        },
        async remove(names: string[]) {
          log.push(`remove ${names.length}`);
          for (const n of names) objects.delete(n);
          return { data: [], error: null };
        },
      }),
    },
    auth: {
      admin: {
        async deleteUser(id: string) {
          log.push(`deleteUser ${id}`);
          return { data: { user: null }, error: null };
        },
      },
    },
  } as unknown as SupabaseClient;
}

describe("supabaseAccountAdmin", () => {
  it("lists every object under the user's folder, through pages and subfolders, and nothing of another user's", async () => {
    const objects = new Set<string>([
      ...Array.from({ length: 1005 }, (_, i) => `${A}/${C1}/study/f${String(i).padStart(4, "0")}.json`),
      `${A}/${C1}/course.json`,
      `${B}/${C1}/course.json`,
      `${A}0/x.json`,
    ]);
    const admin = supabaseAccountAdmin(fakeDb(objects, {}, []));
    const names = await admin.listObjects(A);
    expect(names).toHaveLength(1006);
    expect(names.every((n) => n.startsWith(`${A}/`))).toBe(true);
    await admin.removeObjects(names);
    expect([...objects].sort()).toEqual([`${A}0/x.json`, `${B}/${C1}/course.json`]);
  });

  it("cancels the user's queued jobs only, and sees a running job of the user's only", async () => {
    const tables: Tables = { jobs: [{ user_id: B, status: "running" }, { user_id: B, status: "queued" }, { user_id: A, status: "done" }, { user_id: A, status: "queued" }] };
    const admin = supabaseAccountAdmin(fakeDb(new Set(), tables, []));
    expect(await admin.cancelQueued(A)).toBe(1);
    expect(tables.jobs.map((j) => [j.user_id === A ? "A" : "B", j.status])).toEqual([["B", "running"], ["B", "queued"], ["A", "done"], ["A", "stopped"]]);
    expect(await admin.runningJob(A)).toBe(false);
    tables.jobs.push({ user_id: A, status: "running" });
    expect(await admin.runningJob(A)).toBe(true);
  });

  it("deletes the user's rows only, records a cache delete request and deletes the auth user", async () => {
    const tables: Tables = {
      courses: [{ user_id: A }, { user_id: B }],
      jobs: [{ user_id: A }, { user_id: B }],
      attempts: [{ user_id: A }, { user_id: B }],
      spend: [{ user_id: A }, { user_id: B }],
      upload_signs: [{ user_id: A }, { user_id: B }],
      spend_ledger: [{ email_hash: "h", total_usd: 3 }],
    };
    const log: string[] = [];
    const admin = supabaseAccountAdmin(fakeDb(new Set(), tables, log));
    await admin.deleteRows(A);
    await admin.requestCacheDelete(A);
    await admin.deleteAuthUser(A);
    for (const t of ["courses", "jobs", "attempts", "spend", "upload_signs"]) expect(tables[t], t).toEqual([{ user_id: B }]);
    // The spend is kept by email hash first (record_spend_ledger), and the ledger itself is never deleted.
    expect(log[0]).toBe(`rpc record_spend_ledger ${JSON.stringify({ u: A })}`);
    expect(log.indexOf(`rpc record_spend_ledger ${JSON.stringify({ u: A })}`)).toBeLessThan(log.indexOf("delete spend"));
    expect(tables.spend_ledger).toEqual([{ email_hash: "h", total_usd: 3 }]);
    expect(tables.delete_requests).toEqual([{ user_id: A }]);
    expect(log.at(-1)).toBe(`deleteUser ${A}`);
  });
});

// ---------- the account page's facts ----------

function pageCtx(user: { id: string; email: string } | null, tables: Tables): HostedContext {
  const db = fakeDb(new Set(), tables, []) as unknown as Record<string, unknown>;
  (db as { auth: unknown }).auth = {
    getUser: async () =>
      user ? { data: { user }, error: null } : { data: { user: null }, error: { name: "AuthSessionMissingError", status: 400, message: "missing" } },
  };
  return {
    getUser: async () => user?.id ?? null,
    userDb: () => db as unknown as SupabaseClient,
    serviceDb: () => {
      throw new Error("the account page reads as the user");
    },
    userCapUsd: 5,
    jobCapUsd: 2,
    maxCallUsd: 0.25,
  };
}

describe("accountPage", () => {
  it("shows the email, spend so far of the cap, the user's courses, and whether a job is running", async () => {
    const tables: Tables = {
      spend: [{ user_id: A, total_usd: "1.234" }],
      courses: [{ user_id: A, id: C1, name: "Algebra" }],
      jobs: [{ user_id: A, status: "running" }],
    };
    const page = await accountPage(pageCtx({ id: A, email: "ann@example.com" }, tables));
    expect(page).toEqual({ email: "ann@example.com", spentUsd: 1.234, capUsd: 5, courses: [{ id: C1, name: "Algebra" }], busy: true });
    // A queued job does not block deleting: it is cancelled first.
    tables.jobs = [{ user_id: A, status: "queued" }];
    expect((await accountPage(pageCtx({ id: A, email: "ann@example.com" }, tables)))?.busy).toBe(false);
  });

  it("is zero spend with no spend row, and null when signed out", async () => {
    const page = await accountPage(pageCtx({ id: A, email: "ann@example.com" }, {}));
    expect(page).toMatchObject({ spentUsd: 0, courses: [], busy: false });
    expect(await accountPage(pageCtx(null, {}))).toBeNull();
  });
});
