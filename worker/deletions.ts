import { rm } from "node:fs/promises";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH = 100;

/** The delete_requests table (supabase/migrations/0001_app.sql, service role only): users who deleted their data. */
export interface DeleteRequests {
  /** User ids with a pending request, oldest first (at most one batch). */
  pending(): Promise<string[]>;
  /** Clears every request for this user. */
  finish(user: string): Promise<void>;
}

/**
 * Removes the call cache folder `<cacheDir>/<user id>` of each user who deleted their data, then clears the request.
 * Only a UUID can name a folder, so a bad row can never reach the cache root, its parent or another user's folder; such a
 * row is cleared without removing anything. Returns the number of folders removed (or already gone).
 */
export async function drainDeleteRequests(requests: DeleteRequests, cacheDir: string): Promise<number> {
  const root = path.resolve(cacheDir);
  let removed = 0;
  for (const user of await requests.pending()) {
    if (UUID.test(user)) {
      const dir = path.join(root, user);
      if (path.dirname(dir) !== root) throw new Error(`refusing to remove ${dir}`);
      await rm(dir, { recursive: true, force: true });
      removed += 1;
    } else {
      console.error(`worker: delete request with a user id that is not a UUID (${JSON.stringify(user)}); cleared without removing anything`);
    }
    await requests.finish(user);
  }
  return removed;
}

export function supabaseDeleteRequests(db: SupabaseClient): DeleteRequests {
  return {
    async pending() {
      const { data, error } = await db.from("delete_requests").select("user_id").order("requested_at", { ascending: true }).limit(BATCH);
      if (error) throw new Error(`delete_requests: ${error.message}`);
      return [...new Set(((data as { user_id: unknown }[] | null) ?? []).map((r) => String(r.user_id)))];
    },
    async finish(user) {
      const { error } = await db.from("delete_requests").delete().eq("user_id", user);
      if (error) throw new Error(`delete_requests: ${error.message}`);
    },
  };
}
