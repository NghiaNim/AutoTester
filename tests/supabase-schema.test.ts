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
    expect(tables.sort()).toEqual([...userTables, "llm_cache", "delete_requests"].sort());
  });

  it("keeps delete requests service-only and outliving the auth user", () => {
    const table = sql.match(/create table public\.delete_requests \(([\s\S]*?)\n\);/)?.[1] ?? "";
    expect(table).toMatch(/user_id uuid not null/);
    expect(table).toMatch(/requested_at timestamptz not null default now\(\)/);
    // No foreign key to auth.users: the request must survive the auth user's deletion until the worker drains it.
    expect(table).not.toMatch(/references/);
    expect(sql).toMatch(/alter table public\.delete_requests enable row level security/);
    expect(sql).not.toMatch(/create policy [^;]*on public\.delete_requests/);
    expect(sql).toMatch(/revoke all on public\.delete_requests from anon, authenticated/);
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
    for (const fn of [
      "claim_job(text)",
      "heartbeat(uuid, text)",
      "finish_job(uuid, text, text, text)",
      "append_job_lines(uuid, text, jsonb, numeric)",
      "reserve_spend(uuid, numeric, numeric)",
      "reserve_spend_for_job(uuid, text, numeric, numeric)",
      "settle_job_spend(uuid, text, numeric)",
      "requeue_stale_jobs()",
      "add_spend(uuid, numeric)",
    ]) {
      const f = fn.replace(/[()]/g, "\\$&");
      expect(sql, fn).toMatch(new RegExp(`revoke all on function public\\.${f}\\s+from public, anon, authenticated`));
      expect(sql, fn).toMatch(new RegExp(`grant execute on function public\\.${f}\\s+to service_role`));
    }
    for (const name of ["claim_job", "heartbeat", "finish_job", "append_job_lines", "add_spend", "reserve_spend", "reserve_spend_for_job", "settle_job_spend", "requeue_stale_jobs"]) {
      const body = sql.match(new RegExp(`create or replace function public\\.${name}[\\s\\S]*?\\$\\$;`))?.[0] ?? "";
      expect(body, name).toContain("security definer");
      expect(body, name).toContain("set search_path = ''");
    }
    expect(sql).toContain("for update skip locked");
  });

  it("records each job's reservation, so a crash or redeploy cannot leak it", () => {
    expect(sql).toMatch(/reserved_usd numeric not null default 0/);
    const body = (name: string) => sql.match(new RegExp(`create or replace function public\\.${name}\\b[\\s\\S]*?\\$\\$;`))?.[0] ?? "";
    // Reserving for a job checks the caller holds it, stays within the cap and records the amount on the job.
    const reserve = body("reserve_spend_for_job");
    expect(reserve).toContain("claimed_by = worker");
    expect(reserve).toMatch(/<= cap/);
    expect(reserve).toMatch(/reserved_usd = [^;]*reserved_usd \+ usd/);
    // Settling replaces the reservation with the actual spend once, and only for the worker that holds the job.
    const settle = body("settle_job_spend");
    expect(settle).toContain("claimed_by = worker");
    expect(settle).toMatch(/reserved_usd = 0/);
    expect(settle).toMatch(/actual - /);
    // A stale job gives back what it reserved but had not spent, never less than nothing, and forgets the reservation.
    const requeue = body("requeue_stale_jobs");
    expect(requeue).toMatch(/greatest\(\s*\w*\.?reserved_usd - \w*\.?spent_usd,\s*0\s*\)/);
    expect(requeue).toMatch(/reserved_usd = 0/);
    expect(requeue).toMatch(/update public\.spend/);
    // Finishing a job gives back any reservation still on it, in the same statement, and zeroes it.
    const finish = body("finish_job");
    expect(finish).toMatch(/greatest\(\s*\w*\.?reserved_usd - \w*\.?spent_usd,\s*0\s*\)/);
    expect(finish).toMatch(/reserved_usd = 0/);
    expect(finish).toMatch(/update public\.spend/);
  });

  it("requeues stale jobs after 2 minutes up to 3 attempts", () => {
    expect(sql).toContain("interval '2 minutes'");
    expect(sql).toMatch(/attempts < 3/);
  });

  it("creates a private courses bucket that users may only read, under their own prefix", () => {
    expect(sql).toMatch(/insert into storage\.buckets[^;]*'courses'[^;]*false/);
    expect(sql).not.toMatch(/'courses'[^;]*true\)/);
    const select = sql.match(/create policy [^;]*on storage\.objects\s+for select[^;]*;/);
    expect(select).not.toBeNull();
    expect(select![0]).toContain("bucket_id = 'courses'");
    expect(select![0]).toContain("(storage.foldername(name))[1] = (select auth.uid())::text");
    // Only the server (service key) writes Storage: no insert, update, delete or all policy on storage.objects.
    for (const op of ["insert", "update", "delete", "all"]) {
      expect(sql, op).not.toMatch(new RegExp(`create policy [^;]*on storage\\.objects\\s+for ${op}\\b`));
    }
    expect(sql).not.toMatch(/create policy [^;]*on storage\.objects(?![^;]*\bfor\s)/);
  });

  it("indexes jobs", () => {
    expect(sql).toMatch(/create index [^;]*on public\.jobs \(status, created_at\)/);
    expect(sql).toMatch(/create index [^;]*on public\.jobs \(user_id, course_id\)/);
  });
  it("allows one queued or running job per course", () => {
    expect(sql).toMatch(/create unique index jobs_one_active_per_course on public\.jobs \(course_id\) where status in \('queued', 'running'\)/);
  });

  it("ties jobs and attempts to (course, owner), so a row cannot name another user's course", () => {
    expect(sql).toMatch(/create table public\.courses \([^;]*unique \(id, user_id\)/);
    for (const t of ["jobs", "attempts"]) {
      const table = sql.match(new RegExp(`create table public\\.${t} \\(([\\s\\S]*?)\\n\\);`))?.[1] ?? "";
      expect(table, t).toMatch(/foreign key \(course_id, user_id\) references public\.courses \(id, user_id\) on delete cascade/);
    }
  });

  it("keeps each attempt's timing on its row", () => {
    const table = sql.match(/create table public\.attempts \(([\s\S]*?)\n\);/)?.[1] ?? "";
    expect(table).toMatch(/exam_id text not null/);
    expect(table).toMatch(/minutes numeric not null/);
    expect(table).toMatch(/extra_time_factor numeric not null default 1 check \(extra_time_factor in \(1, 1\.25, 1\.5, 2\)\)/);
    expect(table).not.toMatch(/extra_time boolean/);
  });
});
