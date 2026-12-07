import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { inviteCap } from "@/lib/app/invites";
import type { JobQueue, JobRow, Reservation } from "./queue";
import type { CourseFiles } from "./storage";

const BUCKET = "courses";
const PAGE = 1000;

const CONTENT_TYPE: Record<string, string> = {
  json: "application/json",
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  heic: "image/heic",
};
const contentType = (name: string) => CONTENT_TYPE[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** A service-role client. The service key lives only in the worker's environment. */
export function serviceClient(env: Record<string, string | undefined> = process.env): SupabaseClient {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_KEY?.trim();
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_KEY (the service key) must be set for the worker.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

export function supabaseQueue(db: SupabaseClient): JobQueue {
  return {
    async claim(worker) {
      const rows = await rpc<Record<string, unknown>[] | null>(db, "claim_job", { worker });
      const row = rows?.[0];
      if (!row) return null;
      return {
        id: String(row.id),
        user_id: String(row.user_id),
        course_id: String(row.course_id),
        kind: row.kind as JobRow["kind"],
        input: row.input,
        cap_usd: row.cap_usd === null || row.cap_usd === undefined ? null : Number(row.cap_usd),
        attempts: Number(row.attempts),
      };
    },
    heartbeat: (job, worker) => rpc<boolean>(db, "heartbeat", { job, worker }),
    appendLines: (job, worker, lines, spent) => rpc<boolean>(db, "append_job_lines", { job, worker, lines, spent }),
    finish: (job, worker, status, error) => rpc<boolean>(db, "finish_job", { job, worker, status, error }),
    async userSpent(user) {
      const { data, error } = await db.from("spend").select("total_usd").eq("user_id", user).maybeSingle();
      if (error) throw new Error(`spend: ${error.message}`);
      return data ? Number((data as { total_usd: unknown }).total_usd) : 0;
    },
    userCapUsd: (user) => inviteCap(db, user),
    async reserveForJob(job, worker, usd, cap, dailyCap) {
      const answer = await rpc<string>(db, "reserve_spend_for_job", { job, worker, usd, cap, daily_cap: dailyCap });
      if (answer === "ok" || answer === "user_cap" || answer === "daily_cap" || answer === "refused") return answer as Reservation;
      throw new Error(`reserve_spend_for_job: unexpected answer ${JSON.stringify(answer)}`);
    },
    settleSpend: (job, worker, actual) => rpc<boolean>(db, "settle_job_spend", { job, worker, actual }),
  };
}

export function supabaseFiles(db: SupabaseClient): CourseFiles {
  const bucket = () => db.storage.from(BUCKET);
  /** Storage lists one folder level at a time; folders come back without an id. */
  async function walk(folder: string): Promise<string[]> {
    const out: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await bucket().list(folder, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`list ${folder}: ${error.message}`);
      for (const item of data ?? []) {
        const name = `${folder}/${item.name}`;
        if (item.id === null) out.push(...(await walk(name)));
        else out.push(name);
      }
      if (!data || data.length < PAGE) return out;
    }
  }
  return {
    list: (prefix) => walk(prefix.replace(/\/+$/, "")),
    async download(name) {
      const { data, error } = await bucket().download(name);
      if (error || !data) throw new Error(`download ${name}: ${error?.message ?? "no data"}`);
      return new Uint8Array(await data.arrayBuffer());
    },
    async upload(name, bytes) {
      const { error } = await bucket().upload(name, bytes, { upsert: true, contentType: contentType(name) });
      if (error) throw new Error(`upload ${name}: ${error.message}`);
    },
    async remove(name) {
      const { error } = await bucket().remove([name]);
      if (error) throw new Error(`remove ${name}: ${error.message}`);
    },
  };
}
