import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * An in-memory stand-in for the parts of supabase-js the hosted course store uses: `from(table)` queries and the
 * `courses` Storage bucket. It applies the rules of supabase/migrations/0001_app.sql: a user client sees only its own
 * rows and objects under `<user id>/` (never an answer key, `key.*`), may rename and delete courses but never create
 * them or write jobs, attempts or spend, and never touches the service-only tables; the service client sees all.
 * No network.
 */
export type Role = { kind: "service" } | { kind: "user"; uid: string } | { kind: "anon" };
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string; code?: string; statusCode?: string } | null };
export type Obj = { bytes: Uint8Array; contentType: string; updated_at: string };

/** What a user client may do to each table besides select (the owner policies). */
const USER_OPS: Record<string, string[]> = { courses: ["update", "delete"] };
/** Tables with RLS on and no policies: only the service client reaches them. */
const SERVICE_ONLY = new Set(["upload_signs", "daily_spend", "spend_ledger"]);
const KEYS: Record<string, string[]> = { courses: ["id"], jobs: ["id"], attempts: ["course_id", "mock_n"], spend: ["user_id"], upload_signs: ["id"], daily_spend: ["day"], spend_ledger: ["email_hash"] };
/** The Storage select policy: no user reads an answer key (`key.pdf`, `key.json`). */
const isKey = (name: string) => (name.split("/").pop() ?? "").startsWith("key.");

export class FakeSupabase {
  tables: Record<string, Row[]> = { courses: [], jobs: [], attempts: [], spend: [], upload_signs: [], daily_spend: [], spend_ledger: [] };
  objects = new Map<string, Obj>();
  /** Signed upload URLs handed out (createSignedUploadUrl): token -> object name. */
  signed = new Map<string, string>();
  /** Every table write, with the role that made it. */
  writes: { role: Role["kind"]; table: string; op: string }[] = [];

  constructor(private readonly clock: () => Date = () => new Date()) {}

  now(): string {
    return this.clock().toISOString();
  }

  client(role: Role): SupabaseClient {
    return { from: (table: string) => new Query(this, role, table), storage: { from: (bucket: string) => new Bucket(this, role, bucket) } } as unknown as SupabaseClient;
  }

  /** Seeds one object (as the worker would write it). */
  put(name: string, data: string | Uint8Array, at?: string): void {
    this.objects.set(name, { bytes: typeof data === "string" ? new TextEncoder().encode(data) : data, contentType: "application/octet-stream", updated_at: at ?? this.now() });
  }

  /**
   * The browser's PUT to a signed upload URL (no session needed): writes the object the URL was made for, never
   * replacing one that exists (no upsert). Returns the HTTP status Storage would answer.
   */
  putSigned(signedUrl: string, data: string | Uint8Array): number {
    const token = new URL(signedUrl).searchParams.get("token") ?? "";
    const name = this.signed.get(token);
    if (!name) return 400;
    if (this.objects.has(name)) return 409;
    this.put(name, data);
    return 200;
  }

  text(name: string): string | null {
    const o = this.objects.get(name);
    return o ? new TextDecoder().decode(o.bytes) : null;
  }

  defaults(table: string): Row {
    const now = this.now();
    if (table === "courses") return { id: randomUUID(), created_at: now };
    if (table === "jobs") return { id: randomUUID(), status: "queued", attempts: 0, lines: [], error: null, spent_usd: 0, cap_usd: null, input: {}, claimed_by: null, heartbeat_at: null, created_at: now, finished_at: null };
    if (table === "attempts") return { started_at: now, extra_time_factor: 1, time_up_at: null };
    if (table === "upload_signs") return { created_at: now, finished_at: null };
    return {};
  }
}

/** Numbers compare as numbers; ISO timestamps (and other text) as instants when both parse, else as text. */
function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const ta = Date.parse(String(a));
  const tb = Date.parse(String(b));
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

const denied = (table: string): Result => ({ data: null, error: { message: `permission denied for table ${table}`, code: "42501" } });

class Query implements PromiseLike<Result> {
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: Row = {};
  private upsertIgnore = false;
  private returning = false;
  private filters: ((r: Row) => boolean)[] = [];
  private orderBy: { column: string; ascending: boolean } | null = null;
  private limitN: number | null = null;
  private pick: "one" | "maybe" | null = null;

  constructor(private readonly db: FakeSupabase, private readonly role: Role, private readonly table: string) {}

  select(): this {
    if (this.op === "select") return this;
    this.returning = true;
    return this;
  }
  insert(row: Row): this {
    this.op = "insert";
    this.payload = row;
    return this;
  }
  upsert(row: Row, opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}): this {
    this.op = "upsert";
    this.payload = row;
    this.upsertIgnore = opts.ignoreDuplicates === true;
    return this;
  }
  update(patch: Row): this {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  eq(column: string, value: unknown): this {
    // `col->>key`: a JSON field as text, as PostgREST filters it.
    const [col, key] = column.split("->>");
    if (key !== undefined) this.filters.push((r) => (r[col] as Record<string, unknown> | null)?.[key] !== undefined && String((r[col] as Record<string, unknown>)[key]) === value);
    else this.filters.push((r) => r[column] === value);
    return this;
  }
  in(column: string, values: unknown[]): this {
    this.filters.push((r) => values.includes(r[column]));
    return this;
  }
  gt(column: string, value: string | number): this {
    this.filters.push((r) => r[column] !== null && r[column] !== undefined && compare(r[column], value) > 0);
    return this;
  }
  gte(column: string, value: string | number): this {
    this.filters.push((r) => r[column] !== null && r[column] !== undefined && compare(r[column], value) >= 0);
    return this;
  }
  lt(column: string, value: string | number): this {
    this.filters.push((r) => r[column] !== null && r[column] !== undefined && compare(r[column], value) < 0);
    return this;
  }
  is(column: string, value: null): this {
    this.filters.push((r) => (r[column] ?? null) === value);
    return this;
  }
  order(column: string, opts: { ascending?: boolean } = {}): this {
    this.orderBy = { column, ascending: opts.ascending !== false };
    return this;
  }
  limit(n: number): this {
    this.limitN = n;
    return this;
  }
  maybeSingle(): this {
    this.pick = "maybe";
    return this;
  }
  single(): this {
    this.pick = "one";
    return this;
  }
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(ok, bad);
  }

  private visible(r: Row): boolean {
    if (this.role.kind === "service") return true;
    if (this.role.kind === "anon" || SERVICE_ONLY.has(this.table)) return false;
    return r.user_id === this.role.uid;
  }

  private shape(rows: Row[]): Result {
    const copy = rows.map((r) => structuredClone(r));
    if (this.pick === "maybe") return copy.length > 1 ? { data: null, error: { message: "multiple rows" } } : { data: copy[0] ?? null, error: null };
    if (this.pick === "one") return copy.length === 1 ? { data: copy[0], error: null } : { data: null, error: { message: "not exactly one row" } };
    return { data: copy, error: null };
  }

  private run(): Result {
    const rows = this.db.tables[this.table];
    if (!rows) return { data: null, error: { message: `no table ${this.table}` } };
    if (this.op === "select") {
      let out = rows.filter((r) => this.visible(r) && this.filters.every((f) => f(r)));
      if (this.orderBy) {
        const { column, ascending } = this.orderBy;
        out = [...out].sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : String(a[column]) > String(b[column]) ? 1 : 0) * (ascending ? 1 : -1));
      }
      if (this.limitN !== null) out = out.slice(0, this.limitN);
      return this.shape(out);
    }
    if (this.role.kind !== "service") {
      if (this.role.kind === "anon" || !(USER_OPS[this.table] ?? []).includes(this.op)) return denied(this.table);
      if (this.op !== "delete" && this.payload.user_id !== undefined && this.payload.user_id !== this.role.uid) return denied(this.table);
    }
    this.db.writes.push({ role: this.role.kind, table: this.table, op: this.op });
    const keys = KEYS[this.table] ?? ["id"];
    if (this.op === "insert" || this.op === "upsert") {
      const row = { ...this.db.defaults(this.table), ...this.payload };
      const clash = rows.find((r) => keys.every((k) => r[k] === row[k]));
      if (clash) {
        if (this.op === "upsert" && this.upsertIgnore) return this.shape([]);
        if (this.op === "upsert") {
          Object.assign(clash, this.payload);
          return this.returning ? this.shape([clash]) : { data: null, error: null };
        }
        return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
      }
      // jobs_one_active_per_course: a partial unique index on (course_id) where status is queued or running.
      const active = (r: Row) => r.status === "queued" || r.status === "running";
      if (this.table === "jobs" && active(row) && rows.some((r) => r.course_id === row.course_id && active(r))) {
        return { data: null, error: { message: 'duplicate key value violates unique constraint "jobs_one_active_per_course"', code: "23505" } };
      }
      rows.push(row);
      return this.returning ? this.shape([row]) : { data: null, error: null };
    }
    const hit = rows.filter((r) => this.visible(r) && this.filters.every((f) => f(r)));
    if (this.op === "update") hit.forEach((r) => Object.assign(r, this.payload));
    else this.db.tables[this.table] = rows.filter((r) => !hit.includes(r));
    return this.returning ? this.shape(hit) : { data: null, error: null };
  }
}

class Bucket {
  constructor(private readonly db: FakeSupabase, private readonly role: Role, private readonly bucket: string) {}

  private allowed(name: string): boolean {
    if (this.bucket !== "courses") return false;
    if (this.role.kind === "service") return true;
    if (this.role.kind === "anon") return false;
    return name.startsWith(`${this.role.uid}/`) && !isKey(name);
  }

  /** Users may only read the bucket (select policy); every write needs the service client. */
  private writable(name: string): boolean {
    return this.bucket === "courses" && this.role.kind === "service" && name.length > 0;
  }

  async download(name: string): Promise<Result> {
    const o = this.allowed(name) ? this.db.objects.get(name) : undefined;
    if (!o) return { data: null, error: { message: "Object not found", statusCode: "404" } };
    return { data: new Blob([new Uint8Array(o.bytes)], { type: o.contentType }), error: null };
  }

  async upload(name: string, body: Uint8Array | Blob, opts: { upsert?: boolean; contentType?: string } = {}): Promise<Result> {
    if (!this.writable(name)) return { data: null, error: { message: "new row violates row-level security policy", statusCode: "403" } };
    if (this.db.objects.has(name) && !opts.upsert) return { data: null, error: { message: "The resource already exists", statusCode: "409" } };
    const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : new Uint8Array(body);
    this.db.objects.set(name, { bytes, contentType: opts.contentType ?? "application/octet-stream", updated_at: this.db.now() });
    return { data: { path: name }, error: null };
  }

  async createSignedUploadUrl(name: string, opts: { upsert?: boolean } = {}): Promise<Result> {
    if (!this.writable(name) || opts.upsert) return { data: null, error: { message: "new row violates row-level security policy", statusCode: "403" } };
    const token = `t${this.db.signed.size + 1}`;
    this.db.signed.set(token, name);
    return { data: { signedUrl: `https://fake.supabase.co/storage/v1/object/upload/sign/${this.bucket}/${name}?token=${token}`, path: name, token }, error: null };
  }

  /** Renames one object; like Storage, never onto an object that exists. */
  async move(from: string, to: string): Promise<Result> {
    if (!this.writable(from) || !this.writable(to)) return { data: null, error: { message: "new row violates row-level security policy", statusCode: "403" } };
    const o = this.db.objects.get(from);
    if (!o) return { data: null, error: { message: "Object not found", statusCode: "404" } };
    if (this.db.objects.has(to)) return { data: null, error: { message: "The resource already exists", statusCode: "409" } };
    this.db.objects.delete(from);
    this.db.objects.set(to, { ...o, updated_at: this.db.now() });
    return { data: { message: "Successfully moved" }, error: null };
  }

  async remove(names: string[]): Promise<Result> {
    const gone: string[] = [];
    // Like Storage without a delete policy: a user's remove matches nothing (no error, nothing removed).
    for (const name of names) if (this.writable(name) && this.db.objects.delete(name)) gone.push(name);
    return { data: gone.map((name) => ({ name })), error: null };
  }

  /** One folder level, like Storage: files carry an id, folders come back with id null. */
  async list(folder: string, opts: { limit?: number; offset?: number } = {}): Promise<Result> {
    const prefix = folder.replace(/\/+$/, "") + "/";
    if (!this.allowed(prefix)) return { data: [], error: null };
    const items = new Map<string, { name: string; id: string | null; updated_at: string | null; metadata: { size: number } | null }>();
    for (const [name, o] of this.db.objects) {
      if (!name.startsWith(prefix)) continue;
      if (this.role.kind !== "service" && isKey(name)) continue;
      const rest = name.slice(prefix.length);
      const [head, ...more] = rest.split("/");
      if (more.length === 0) items.set(head, { name: head, id: `id-${name}`, updated_at: o.updated_at, metadata: { size: o.bytes.length } });
      else if (!items.has(head)) items.set(head, { name: head, id: null, updated_at: null, metadata: null });
    }
    const sorted = [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
    const offset = opts.offset ?? 0;
    return { data: sorted.slice(offset, offset + (opts.limit ?? 100)), error: null };
  }
}
