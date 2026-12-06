import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "supabase/migrations/0001_app.sql"), "utf8")
  .replace(/--.*$/gm, "")
  .toLowerCase();

const tables = [...sql.matchAll(/create table (?:if not exists )?public\.(\w+)/g)].map((m) => m[1]);
const userTables = ["courses", "jobs", "attempts", "spend"];

describe("hosted schema (static SQL checks)", () => {
  it("defines the expected tables", () => {
    expect(tables.sort()).toEqual([...userTables, "llm_cache"].sort());
  });

  it("enables RLS on every table", () => {
    for (const t of tables) {
      expect(sql, t).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
    }
  });

  it("gives every user table owner policies using auth.uid()", () => {
    for (const t of userTables) {
      const policies = [...sql.matchAll(new RegExp(`create policy [^;]*? on public\\.${t}\\b[^;]*;`, "g"))].map((m) => m[0]);
      expect(policies.length, t).toBeGreaterThan(0);
      for (const p of policies) expect(p, t).toContain("(select auth.uid())");
      expect(policies.join(" "), t).toMatch(/user_id\s*=\s*\(select auth\.uid\(\)\)/);
    }
  });

  it("makes jobs, attempts and spend server-written", () => {
    for (const t of ["jobs", "attempts", "spend"]) {
      expect(sql, t).not.toMatch(new RegExp(`create policy [^;]*on public\\.${t}\\s+for (insert|update|delete|all)`));
      expect(sql, t).toMatch(new RegExp(`revoke insert, update, delete on public\\.${t} from authenticated, anon`));
    }
    expect(sql).toMatch(/revoke all on public\.llm_cache from anon, authenticated/);
  });

  it("checks the caller in worker functions", () => {
    expect(sql).toContain("function public.heartbeat(job uuid, worker text)");
    expect(sql.match(/claimed_by = worker/g)?.length).toBeGreaterThanOrEqual(3);
    expect(sql).toMatch(/check \(kind in \('prep', 'exam', 'read', 'grade'\)\)/);
  });

  it("gives llm_cache no policy", () => {
    expect(sql).not.toMatch(/create policy [^;]*on public\.llm_cache/);
  });

  it("locks job functions to the service role", () => {
    for (const fn of ["claim_job(text)", "heartbeat(uuid, text)", "finish_job(uuid, text, text, text)", "append_job_lines(uuid, text, jsonb, numeric)", "reserve_spend(uuid, numeric, numeric)", "requeue_stale_jobs()", "add_spend(uuid, numeric)"]) {
      const f = fn.replace(/[()]/g, "\\$&");
      expect(sql, fn).toMatch(new RegExp(`revoke all on function public\\.${f}\\s+from public, anon, authenticated`));
      expect(sql, fn).toMatch(new RegExp(`grant execute on function public\\.${f}\\s+to service_role`));
    }
    for (const name of ["claim_job", "heartbeat", "finish_job", "append_job_lines", "add_spend", "reserve_spend"]) {
      const body = sql.match(new RegExp(`create or replace function public\\.${name}[\\s\\S]*?\\$\\$;`))?.[0] ?? "";
      expect(body, name).toContain("security definer");
      expect(body, name).toContain("set search_path = ''");
    }
    expect(sql).toContain("for update skip locked");
  });

  it("requeues stale jobs after 2 minutes up to 3 attempts", () => {
    expect(sql).toContain("interval '2 minutes'");
    expect(sql).toMatch(/attempts < 3/);
  });

  it("creates a private courses bucket with prefix-scoped policies", () => {
    expect(sql).toMatch(/insert into storage\.buckets[^;]*'courses'[^;]*false/);
    expect(sql).not.toMatch(/'courses'[^;]*true\)/);
    for (const op of ["select", "insert", "update", "delete"]) {
      const m = sql.match(new RegExp(`create policy [^;]*on storage\\.objects\\s+for ${op}[^;]*;`));
      expect(m, op).not.toBeNull();
      expect(m![0], op).toContain("bucket_id = 'courses'");
      expect(m![0], op).toContain("(storage.foldername(name))[1] = (select auth.uid())::text");
    }
  });

  it("indexes jobs", () => {
    expect(sql).toMatch(/create index [^;]*on public\.jobs \(status, created_at\)/);
    expect(sql).toMatch(/create index [^;]*on public\.jobs \(user_id, course_id\)/);
  });
});
