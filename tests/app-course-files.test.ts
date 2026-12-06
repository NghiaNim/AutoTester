import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobAction, prepAction } from "@/lib/app/actions";
import { COURSE_LIMIT_BYTES, FILE_LIMIT_BYTES, courseFolderName, serverFileName } from "@/lib/app/course-files";
import { folderStore } from "@/lib/app/store/folder";
import { supabaseStore } from "@/lib/app/store/supabase";
import type { HostedContext } from "@/lib/app/store/supabase";
import { classify } from "@/lib/study/course";
import { prep } from "@/lib/study/commands";
import { err, ok } from "@/lib/utils/result";
import type { Result } from "@/lib/utils/result";
import { FakeSupabase } from "./helpers/fake-supabase";
import { COURSE_NAME, FAKE_STYLE, makeCourse, studyIo } from "./helpers/study-course";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CA = "11111111-1111-4111-8111-111111111111";
const CB = "22222222-2222-4222-8222-222222222222";

const PDF = new TextEncoder().encode("%PDF-1.4\n% a tiny pdf\n");
const DOCX = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode("....[Content_Types].xml....word/document.xml....")]);
const TEXT = new TextEncoder().encode("just some notes\n");

type Body = { error?: string; id?: string; name?: string; file?: string; deleted?: boolean };
const read = async (res: Response) => ({ status: res.status, ...((await res.json()) as Body) });

function filesRequest(host: string, file: { bytes: Uint8Array; name: string } | null, kind: string | null, headers: Record<string, string> = {}): Promise<Request> {
  const form = new FormData();
  if (file) form.append("file", new Blob([new Uint8Array(file.bytes)]), file.name);
  if (kind !== null) form.append("kind", kind);
  const draft = new Request(`http://${host}/x`, { method: "POST", body: form });
  return draft.arrayBuffer().then(
    (buf) =>
      new Request(`http://${host}/api/c/x/files`, {
        method: "POST",
        headers: { host, "x-study-upload": "1", "content-type": draft.headers.get("content-type")!, "content-length": String(buf.byteLength), ...headers },
        body: buf,
      }),
  );
}

describe("names", () => {
  it("course folder names are sanitised to [a-z0-9-_]", () => {
    expect(courseFolderName("My Course: CS 101!")).toBe("my-course-cs-101");
    expect(courseFolderName("  Chem_2 (Spring) ")).toBe("chem_2-spring");
    expect(courseFolderName("../../etc")).toBe("etc");
    expect(courseFolderName("...")).toBeNull();
    expect(courseFolderName("")).toBeNull();
    expect(courseFolderName(".hidden")).toBe("hidden");
  });

  it("server file names say past exam or lecture, so prep classifies them as the user marked them", () => {
    const exam = serverFileName("exam", "Spring 2023 (v2).pdf", "pdf", 1);
    expect(exam).toBe("exam-spring-2023-v2.pdf");
    expect(classify(exam)).toBe("sample");
    // A lecture file whose own name has a past-exam word is still lecture material.
    const lecture = serverFileName("lecture", "Practice problems - Final review.pdf", "pdf", 1);
    expect(lecture).toMatch(/^lecture-[a-z0-9-]+\.pdf$/);
    expect(classify(lecture)).toBe("material");
    expect(serverFileName("lecture", "week 1.docx", "docx", 2)).toBe("lecture-week-1-2.docx");
    expect(serverFileName("exam", "....pdf", "pdf", 1)).toBe("exam-file.pdf");
  });
});

describe("local mode", () => {
  let root: string;
  const HOST = "localhost:3000";
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`http://${HOST}/api/x`, { method: "POST", headers: { host: HOST, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const s = () => folderStore({ root, capRoot: root });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "mts-newcourse-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("creates a course folder with a sanitised, unique name", async () => {
    const first = await read(await s().createCourse(post({ name: "Intro Physics!" })));
    expect(first).toMatchObject({ status: 201, id: "intro-physics" });
    expect(existsSync(path.join(root, "intro-physics"))).toBe(true);
    const second = await read(await s().createCourse(post({ name: "intro physics" })));
    expect(second).toMatchObject({ status: 201, id: "intro-physics-2" });
    expect((await s().createCourse(post({ name: "..." }))).status).toBe(400);
    expect((await s().createCourse(post({ name: "x" }, { host: "evil.com" }))).status).toBe(403);
    expect((await s().createCourse(post({ name: "x" }, { "content-type": "text/plain" }))).status).toBe(415);
  });

  it("adds files under server-made names, lists them, and removes them to the trash", async () => {
    await s().createCourse(post({ name: "phys" }));
    const exam = await read(await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "Midterm 2024.pdf" }, "exam"), "phys"));
    expect(exam).toMatchObject({ status: 200, file: "exam-midterm-2024.pdf" });
    const lecture = await read(await s().addFile(await filesRequest(HOST, { bytes: DOCX, name: "Quiz prep notes.docx" }, "lecture"), "phys"));
    expect(lecture.status).toBe(200);
    expect(lecture.file).toMatch(/^lecture-.*\.docx$/);
    expect(await readFile(path.join(root, "phys", "exam-midterm-2024.pdf"))).toEqual(Buffer.from(PDF));

    const view = (await s().courseFiles("phys"))!;
    expect(view.editable).toBe(true);
    expect(view.files.map((f) => [f.name, f.kind]).sort()).toEqual([
      ["exam-midterm-2024.pdf", "exam"],
      [lecture.file, "lecture"],
    ].sort());

    const removed = await s().removeFile(post({ name: "exam-midterm-2024.pdf" }), "phys");
    expect(removed.status).toBe(200);
    expect(existsSync(path.join(root, "phys", "exam-midterm-2024.pdf"))).toBe(false);
    const trash = await readdir(path.join(root, ".trash"), { recursive: true });
    expect(trash.some((n) => String(n).endsWith("exam-midterm-2024.pdf"))).toBe(true);
    expect((await s().removeFile(post({ name: "../other/x.pdf" }), "phys")).status).toBe(404);
    expect((await s().removeFile(post({ name: "nope.pdf" }), "phys")).status).toBe(404);
  });

  it("refuses unsupported types, unsafe original names, missing kind and oversize files", async () => {
    await s().createCourse(post({ name: "phys" }));
    const add = async (bytes: Uint8Array, name: string, kind: string | null = "lecture", headers: Record<string, string> = {}) =>
      read(await s().addFile(await filesRequest(HOST, { bytes, name }, kind, headers), "phys"));
    expect((await add(TEXT, "notes.txt")).status).toBe(415);
    expect((await add(PDF, "../../evil.pdf")).status).toBe(400);
    expect((await add(PDF, "a\\b.pdf")).status).toBe(400);
    expect((await add(PDF, "ok.pdf", null)).status).toBe(400);
    expect((await add(PDF, "ok.pdf", "homework")).status).toBe(400);
    expect((await add(PDF, "big.pdf", "lecture", { "content-length": String(FILE_LIMIT_BYTES + 5 * 1024 * 1024) })).status).toBe(413);
    // A course already at its size cap takes no more files.
    await writeFile(path.join(root, "phys", "lecture-huge.pdf"), "");
    await truncate(path.join(root, "phys", "lecture-huge.pdf"), COURSE_LIMIT_BYTES);
    const full = await add(PDF, "more.pdf");
    expect(full.status).toBe(413);
    expect(full.error).toMatch(/300 MB/);
    expect((await readdir(path.join(root, "phys"))).sort()).toEqual(["lecture-huge.pdf"]);
  });

  it("checks pictures can be opened", async () => {
    await s().createCourse(post({ name: "phys" }));
    const png = new Uint8Array(await QRCode.toBuffer("hello", { type: "png", width: 200 }));
    expect((await read(await s().addFile(await filesRequest(HOST, { bytes: png, name: "board.png" }, "lecture"), "phys"))).file).toBe("lecture-board.png");
    const broken = png.slice(0, 40);
    expect((await s().addFile(await filesRequest(HOST, { bytes: broken, name: "bad.png" }, "lecture"), "phys")).status).toBe(415);
  });

  it("Read my course is refused with a readable message when there is no past exam", async () => {
    await s().createCourse(post({ name: "phys" }));
    await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "slides.pdf" }, "lecture"), "phys");
    const res = await read(await s().prep(post({}), "phys"));
    expect(res.status).toBe(422);
    expect(res.error).toMatch(/past exam/i);
    expect(res.error).toMatch(/exam, midterm, final, quiz, test or practice/);
  });

  it("a change to the files drops an app-made course.json so prep reads the folder again; a hand-written one is kept", async () => {
    await s().createCourse(post({ name: "phys" }));
    await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "a.pdf" }, "exam"), "phys");
    await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "b.pdf" }, "lecture"), "phys");
    const made = { schema_version: 1, name: "phys", samples: ["exam-a.pdf"], materials: ["lecture-b.pdf"] };
    await writeFile(path.join(root, "phys", "course.json"), JSON.stringify(made));
    await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "c.pdf" }, "lecture"), "phys");
    expect(existsSync(path.join(root, "phys", "course.json"))).toBe(false);

    const own = { schema_version: 1, name: "Physics", samples: ["exam-a.pdf"], materials: ["lecture-b.pdf"] };
    await writeFile(path.join(root, "phys", "course.json"), JSON.stringify(own));
    await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "d.pdf" }, "lecture"), "phys");
    expect(JSON.parse(await readFile(path.join(root, "phys", "course.json"), "utf8"))).toEqual(own);
  });

  it("files are read-only once the course has been read", async () => {
    await s().createCourse(post({ name: "phys" }));
    const dir = path.join(root, "phys");
    await mkdir(path.join(dir, "study"), { recursive: true });
    await writeFile(path.join(dir, "course.json"), JSON.stringify({ schema_version: 1, name: "phys", samples: ["exam-a.pdf"], materials: ["lecture-b.pdf"] }));
    await writeFile(path.join(dir, "study", "past-questions.json"), "{}");
    const { FAKE_STYLE } = await import("./helpers/study-course");
    await writeFile(path.join(dir, "study", "style.json"), JSON.stringify(FAKE_STYLE));
    await writeFile(path.join(dir, "study", "materials.json"), JSON.stringify({ topics: [] }));
    expect((await s().courseFiles("phys"))!.editable).toBe(false);
    expect((await s().addFile(await filesRequest(HOST, { bytes: PDF, name: "x.pdf" }, "lecture"), "phys")).status).toBe(409);
  });

  it("renames the course folder and deletes it into .trash only after the confirm step", async () => {
    await s().createCourse(post({ name: "phys" }));
    const renamed = await read(await s().renameCourse(post({ name: "Physics 2" }), "phys"));
    expect(renamed).toMatchObject({ status: 200, id: "physics-2" });
    expect(existsSync(path.join(root, "phys"))).toBe(false);
    expect(existsSync(path.join(root, "physics-2"))).toBe(true);

    expect((await s().deleteCourse(post({}), "physics-2")).status).toBe(400);
    expect((await s().deleteCourse(post({ confirm: "yes" }), "physics-2")).status).toBe(400);
    expect(existsSync(path.join(root, "physics-2"))).toBe(true);
    const gone = await read(await s().deleteCourse(post({ confirm: "delete" }), "physics-2"));
    expect(gone).toMatchObject({ status: 200, deleted: true });
    expect(existsSync(path.join(root, "physics-2"))).toBe(false);
    expect((await readdir(path.join(root, ".trash"))).some((n) => n.startsWith("physics-2"))).toBe(true);
    expect((await s().listCourses())!.map((c) => c.id)).toEqual([]);
    expect((await s().deleteCourse(post({ confirm: "delete" }), "../" + path.basename(root))).status).toBe(404);
  });
});

describe("local prep after changed files", () => {
  it("a course without course.json is read again from scratch (redo), so outputs of a partial run are rebuilt", async () => {
    (globalThis as Record<string, unknown>).__studyAppJobs = undefined;
    const made = await makeCourse();
    try {
      expect((await prep(made.dir, studyIo().io, {})).error).toBeNull();
      // A partial earlier run made style.json from the old past exams; the files then changed, which drops course.json.
      await writeFile(path.join(made.dir, "study", "style.json"), JSON.stringify({ ...FAKE_STYLE, name: "STALE from the old exams" }));
      await rm(path.join(made.dir, "study", "materials.json"));
      await rm(path.join(made.dir, "course.json"));
      const env = { root: path.dirname(made.dir), makeIo: () => ok({ deps: studyIo().io.deps, cap_usd: 4.5 }) };
      const post = new Request("http://localhost:3000/api/c/x/prep", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json" }, body: "{}" });
      const res = await prepAction(post, COURSE_NAME, env);
      expect(res.status).toBe(202);
      const { id } = (await res.json()) as { id: string };
      await vi.waitFor(async () => expect(((await jobAction(COURSE_NAME, id, env).json()) as { status: string }).status).toBe("done"), { timeout: 30_000 });
      const style = JSON.parse(await readFile(path.join(made.dir, "study", "style.json"), "utf8")) as { name: string };
      expect(style.name).not.toMatch(/STALE/);
      expect(existsSync(path.join(made.dir, "study", "materials.json"))).toBe(true);
    } finally {
      await made.cleanup();
    }
  });
});

describe("local prep redo marker", () => {
  it("a change to the files sets study/.redo-pending; prep redoes while it is there and clears it only when it finishes", async () => {
    (globalThis as Record<string, unknown>).__studyAppJobs = undefined;
    const made = await makeCourse();
    try {
      const root = path.dirname(made.dir);
      const HOST = "localhost:3000";
      const marker = path.join(made.dir, "study", ".redo-pending");
      const store = folderStore({ root, capRoot: root });
      expect((await store.addFile(await filesRequest(HOST, { bytes: PDF, name: "Final 2026.pdf" }, "exam"), COURSE_NAME)).status).toBe(200);
      expect(existsSync(marker)).toBe(true);
      // A partial run wrote course.json; the marker keeps the next prep redoing.
      await writeFile(path.join(made.dir, "course.json"), JSON.stringify({ schema_version: 1, name: COURSE_NAME, samples: ["2024-final.pdf"], materials: ["week1-slides.pdf"] }));
      const seen: (boolean | undefined)[] = [];
      let result = err("prep failed", 502) as Result<unknown>;
      const env = { root, makeIo: () => ok({ deps: studyIo().io.deps, cap_usd: 4.5 }), commands: { prep: async (_dir: string, _io: unknown, opts: { redo?: boolean }) => (seen.push(opts.redo), result) } };
      const post = () => new Request(`http://${HOST}/api/c/x/prep`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: "{}" });
      const run = async () => {
        const res = await prepAction(post(), COURSE_NAME, env as never);
        expect(res.status).toBe(202);
        const { id } = (await res.json()) as { id: string };
        await vi.waitFor(async () => expect(((await jobAction(COURSE_NAME, id, env as never).json()) as { status: string }).status).not.toBe("running"));
      };
      await run();
      expect(seen).toEqual([true]);
      expect(existsSync(marker)).toBe(true);
      result = ok(null);
      await run();
      expect(seen).toEqual([true, true]);
      expect(existsSync(marker)).toBe(false);
      await run();
      expect(seen).toEqual([true, true, false]);
    } finally {
      await made.cleanup();
    }
  });
});

describe("hosted mode", () => {
  let fake: FakeSupabase;
  const HOST = "study.example.com";
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`https://${HOST}/api/x`, { method: "POST", headers: { host: HOST, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  function store(uid: string | null) {
    const ctx: HostedContext = {
      getUser: async () => uid,
      userDb: () => fake.client(uid ? { kind: "user", uid } : { kind: "anon" }),
      serviceDb: () => fake.client({ kind: "service" }),
      userCapUsd: 5,
      jobCapUsd: 2,
      maxCallUsd: 0.1,
    };
    return supabaseStore(ctx);
  }
  type Signed = { status: number; id?: string; url?: string; content_type?: string; error?: string };
  async function sign(uid: string, course: string, name: string, size: number, kind = "exam"): Promise<Signed> {
    const res = await store(uid).signFile(post({ name, size, kind }), course);
    return { status: res.status, ...((await res.json()) as object) };
  }
  /** The browser's three steps: sign, PUT straight to Storage, finish. */
  async function add(uid: string, course: string, bytes: Uint8Array, name: string, kind = "exam") {
    const signed = await sign(uid, course, name, bytes.length, kind);
    if (signed.status !== 200) return { status: signed.status, error: signed.error } as Body & { status: number };
    expect(fake.putSigned(signed.url!, bytes)).toBe(200);
    return read(await store(uid).finishFile(post({ id: signed.id }), course));
  }
  const pendingNames = (uid: string) => [...fake.objects.keys()].filter((k) => k.startsWith(`${uid}/pending/`));
  const courseNames = (uid: string, course: string) => [...fake.objects.keys()].filter((k) => k.startsWith(`${uid}/${course}/`));

  beforeEach(() => {
    fake = new FakeSupabase();
    fake.tables.courses.push({ id: CA, user_id: A, name: "Physics", created_at: new Date().toISOString() });
    fake.tables.courses.push({ id: CB, user_id: B, name: "Biology", created_at: new Date().toISOString() });
    fake.put(`${B}/${CB}/exam-old.pdf`, "%PDF-b");
  });

  it("the server creates the course row after counting the user's courses, at most 50 per user; users cannot insert one", async () => {
    const res = await read(await store(A).createCourse(post({ name: "  Organic Chemistry  " })));
    expect(res.status).toBe(201);
    const row = fake.tables.courses.find((r) => r.id === res.id)!;
    expect(row).toMatchObject({ user_id: A, name: "Organic Chemistry" });
    expect(fake.writes.find((w) => w.table === "courses")?.role).toBe("service");
    // No insert policy: a user calling the database directly cannot get past the count.
    const direct = await fake.client({ kind: "user", uid: A }).from("courses").insert({ user_id: A, name: "Sneaky" });
    expect(direct.error).not.toBeNull();
    expect((await store(null).createCourse(post({ name: "x" }))).status).toBe(401);
    expect((await store(A).createCourse(post({ name: "   " }))).status).toBe(400);
    expect((await store(A).createCourse(post({ name: "x" }, { origin: "https://evil.example" }))).status).toBe(403);
    for (let i = fake.tables.courses.filter((r) => r.user_id === A).length; i < 50; i++) fake.tables.courses.push({ id: `c${i}`, user_id: A, name: `c${i}` });
    const full = await read(await store(A).createCourse(post({ name: "One more" })));
    expect(full.status).toBe(409);
    expect(full.error).toMatch(/50 courses/);
  });

  it("signs an upload to a server-chosen pending path; the browser's file then becomes a course file under a server-made name", async () => {
    const signed = await sign(A, CA, "Final 2022.pdf", PDF.length);
    expect(signed.status).toBe(200);
    expect(signed.content_type).toBe("application/pdf");
    const path = fake.signed.get(new URL(signed.url!).searchParams.get("token")!)!;
    expect(path).toBe(`${A}/pending/${CA}/${signed.id}/exam-final-2022.pdf`);
    expect(signed.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(fake.putSigned(signed.url!, PDF)).toBe(200);
    const done = await read(await store(A).finishFile(post({ id: signed.id }), CA));
    expect(done).toMatchObject({ status: 200, file: "exam-final-2022.pdf" });
    expect(fake.objects.has(`${A}/${CA}/exam-final-2022.pdf`)).toBe(true);
    expect(pendingNames(A)).toEqual([]);
    // The same name again gets its own object; nothing is replaced. Finishing twice finds nothing.
    expect((await add(A, CA, PDF, "Final 2022.pdf")).file).toBe("exam-final-2022-2.pdf");
    expect((await store(A).finishFile(post({ id: signed.id }), CA)).status).toBe(404);
  });

  it("sign refuses before any upload: another user's course, no session, bad names, types and sizes", async () => {
    expect((await sign(A, CB, "x.pdf", 10)).status).toBe(404);
    expect((await store(null).signFile(post({ name: "x.pdf", size: 10, kind: "exam" }), CA)).status).toBe(401);
    expect((await store(A).signFile(post({ name: "x.pdf", size: 10, kind: "exam" }, { "sec-fetch-site": "cross-site" }), CA)).status).toBe(403);
    expect((await sign(A, CA, "a/../b.pdf", 10)).status).toBe(400);
    expect((await sign(A, CA, "notes.txt", 10)).status).toBe(415);
    expect((await sign(A, CA, "x.pdf", 10, "homework")).status).toBe(400);
    expect((await sign(A, CA, "big.pdf", FILE_LIMIT_BYTES + 1)).status).toBe(413);
    expect(fake.signed.size).toBe(0);
  });

  it("finish checks the stored object itself and deletes it when it is bad", async () => {
    // Signed as a PDF, but the bytes are text.
    const lie = await sign(A, CA, "notes.pdf", TEXT.length, "lecture");
    fake.putSigned(lie.url!, TEXT);
    const refused = await read(await store(A).finishFile(post({ id: lie.id }), CA));
    expect(refused.status).toBe(415);
    expect(pendingNames(A)).toEqual([]);
    expect(courseNames(A, CA)).toEqual([]);

    // Declared small, stored large: the real size from Storage decides.
    const big = await sign(A, CA, "big.pdf", 10, "lecture");
    const huge = new Uint8Array(FILE_LIMIT_BYTES + 10);
    huge.set(PDF);
    fake.putSigned(big.url!, huge);
    expect((await store(A).finishFile(post({ id: big.id }), CA)).status).toBe(413);
    expect(pendingNames(A)).toEqual([]);

    // A Word file named .pdf is kept under its real type.
    const word = await sign(A, CA, "week1.pdf", DOCX.length, "lecture");
    fake.putSigned(word.url!, DOCX);
    expect((await read(await store(A).finishFile(post({ id: word.id }), CA))).file).toBe("lecture-week1.docx");

    // A broken picture.
    const png = new Uint8Array(await QRCode.toBuffer("hello", { type: "png", width: 200 }));
    const pic = await sign(A, CA, "board.png", 40, "lecture");
    fake.putSigned(pic.url!, png.slice(0, 40));
    expect((await store(A).finishFile(post({ id: pic.id }), CA)).status).toBe(415);
    expect(pendingNames(A)).toEqual([]);
  });

  it("the course size cap counts the files actually stored", async () => {
    fake.put(`${A}/${CA}/lecture-huge.pdf`, new Uint8Array(COURSE_LIMIT_BYTES - 5));
    const signed = await sign(A, CA, "more.pdf", 4, "lecture");
    expect(signed.status).toBe(200);
    fake.putSigned(signed.url!, PDF);
    const res = await read(await store(A).finishFile(post({ id: signed.id }), CA));
    expect(res.status).toBe(413);
    expect(res.error).toMatch(/300 MB/);
    expect(pendingNames(A)).toEqual([]);
  });

  it("two finishes at the same moment cannot take the course over its size cap", async () => {
    const half = new Uint8Array(4 * 1024);
    half.set(PDF);
    fake.put(`${A}/${CA}/lecture-huge.pdf`, new Uint8Array(COURSE_LIMIT_BYTES - half.length - 10));
    const one = await sign(A, CA, "one.pdf", half.length, "lecture");
    const two = await sign(A, CA, "two.pdf", half.length, "lecture");
    fake.putSigned(one.url!, half);
    fake.putSigned(two.url!, half);
    const results = await Promise.all([store(A).finishFile(post({ id: one.id }), CA), store(A).finishFile(post({ id: two.id }), CA)]);
    expect(results.map((r) => r.status)).toContain(413);
    const total = courseNames(A, CA).reduce((t, k) => t + fake.objects.get(k)!.bytes.length, 0);
    expect(total).toBeLessThanOrEqual(COURSE_LIMIT_BYTES);
    expect(pendingNames(A)).toEqual([]);
  });

  it("users cannot write Storage themselves: every write in the flow is the server's", async () => {
    const user = fake.client({ kind: "user", uid: A }).storage.from("courses");
    expect((await user.upload(`${A}/${CA}/study/style.json`, new Uint8Array([1]))).error).not.toBeNull();
    expect((await user.createSignedUploadUrl(`${A}/${CA}/exam-x.pdf`)).error).not.toBeNull();
    expect((await add(A, CA, PDF, "Final.pdf")).status).toBe(200);
  });

  it("another user cannot finish into your course, and unfinished uploads stay hidden from the course", async () => {
    const signed = await sign(A, CA, "Final.pdf", PDF.length);
    fake.putSigned(signed.url!, PDF);
    expect((await store(B).finishFile(post({ id: signed.id }), CA)).status).toBe(404);
    expect((await store(B).finishFile(post({ id: signed.id }), CB)).status).toBe(404);
    // Unfinished: not a course file, not under the course folder the worker mirrors.
    expect(courseNames(A, CA)).toEqual([]);
    expect((await store(A).courseFiles(CA))!.files).toEqual([]);
    const prep = await read(await store(A).prep(post({}), CA));
    expect(prep.status).toBe(422);
    expect(pendingNames(A)).toHaveLength(1);
  });

  it("the old multipart route is not used in hosted mode", async () => {
    expect((await store(A).addFile(await filesRequest(HOST, { bytes: PDF, name: "x.pdf" }, "exam"), CA)).status).toBe(410);
  });

  it("lists the course's files and removes one of them, never anyone else's", async () => {
    await add(A, CA, PDF, "Final.pdf", "exam");
    await add(A, CA, DOCX, "Week 1.docx", "lecture");
    const view = (await store(A).courseFiles(CA))!;
    expect(view.files.map((f) => [f.name, f.kind])).toEqual([
      ["exam-final.pdf", "exam"],
      ["lecture-week-1.docx", "lecture"],
    ]);
    expect(view.editable).toBe(true);
    expect(await store(A).courseFiles(CB)).toBeNull();
    expect((await store(A).removeFile(post({ name: "exam-final.pdf" }), CA)).status).toBe(200);
    expect(fake.objects.has(`${A}/${CA}/exam-final.pdf`)).toBe(false);
    expect((await store(A).removeFile(post({ name: "exam-old.pdf" }), CB)).status).toBe(404);
    expect((await store(A).removeFile(post({ name: "../x" }), CA)).status).toBe(404);
    expect(fake.objects.has(`${B}/${CB}/exam-old.pdf`)).toBe(true);
  });

  it("Read my course is refused with a readable message when there is no past exam, and queues prep (redo) when there is", async () => {
    await add(A, CA, PDF, "slides.pdf", "lecture");
    const refused = await read(await store(A).prep(post({}), CA));
    expect(refused.status).toBe(422);
    expect(refused.error).toMatch(/past exam/i);
    expect(fake.tables.jobs).toHaveLength(0);
    await add(A, CA, PDF, "2023.pdf", "exam");
    expect((await store(A).prep(post({}), CA)).status).toBe(202);
    // No course.json: prep rediscovers the files and rebuilds what a partial run left.
    expect(fake.tables.jobs[0]).toMatchObject({ kind: "prep", input: { redo: true } });
  });

  it("a change to the files drops course.json so prep reads the course again", async () => {
    fake.put(`${A}/${CA}/course.json`, "{}");
    await add(A, CA, PDF, "slides.pdf", "lecture");
    expect(fake.objects.has(`${A}/${CA}/course.json`)).toBe(false);
  });

  it("a change to the files sets study/.redo-pending; prep redoes while it is there, even after a partial run wrote course.json", async () => {
    await add(A, CA, PDF, "2023.pdf", "exam");
    expect(fake.objects.has(`${A}/${CA}/study/.redo-pending`)).toBe(true);
    // A partial prep wrote course.json, then failed: the marker is still there, so the next prep still redoes.
    fake.put(`${A}/${CA}/course.json`, JSON.stringify({ schema_version: 1, name: "Physics", samples: ["exam-2023.pdf"], materials: [] }));
    expect((await store(A).prep(post({}), CA)).status).toBe(202);
    expect(fake.tables.jobs[0]).toMatchObject({ kind: "prep", input: { redo: true } });
    // The worker clears the marker after a prep that finished; then prep keeps its outputs.
    fake.tables.jobs[0].status = "done";
    fake.objects.delete(`${A}/${CA}/study/.redo-pending`);
    expect((await store(A).prep(post({}), CA)).status).toBe(202);
    expect(fake.tables.jobs[1]).toMatchObject({ kind: "prep", input: {} });
    fake.tables.jobs[1].status = "done";
    // Removing a file sets it again.
    expect((await store(A).removeFile(post({ name: "exam-2023.pdf" }), CA)).status).toBe(200);
    expect(fake.objects.has(`${A}/${CA}/study/.redo-pending`)).toBe(true);
    // The marker is not a course file.
    expect((await store(A).courseFiles(CA))!.files).toEqual([]);
  });

  it("files are read-only while a job runs and once the course has been read", async () => {
    fake.tables.jobs.push({ ...fake.defaults("jobs"), user_id: A, course_id: CA, kind: "prep", status: "queued" });
    expect((await sign(A, CA, "x.pdf", 10)).status).toBe(409);
    expect((await store(A).courseFiles(CA))!.editable).toBe(false);
    fake.tables.jobs[0].status = "done";
    const { FAKE_STYLE } = await import("./helpers/study-course");
    fake.put(`${A}/${CA}/course.json`, "{}");
    fake.put(`${A}/${CA}/study/style.json`, JSON.stringify(FAKE_STYLE));
    fake.put(`${A}/${CA}/study/materials.json`, JSON.stringify({ topics: [] }));
    fake.put(`${A}/${CA}/study/past-questions.json`, "{}");
    const view = (await store(A).courseFiles(CA))!;
    expect(view).toMatchObject({ editable: false });
    expect(view.locked).toMatch(/has been read/);
    expect((await store(A).removeFile(post({ name: "course.json" }), CA)).status).toBe(409);
  });

  it("renames the user's course; another user's is not found", async () => {
    expect((await store(A).renameCourse(post({ name: "Physics II" }), CA)).status).toBe(200);
    expect(fake.tables.courses.find((r) => r.id === CA)!.name).toBe("Physics II");
    expect((await store(A).renameCourse(post({ name: "Mine now" }), CB)).status).toBe(404);
    expect(fake.tables.courses.find((r) => r.id === CB)!.name).toBe("Biology");
  });

  it("deletes the course's Storage objects (pending uploads too) then its row, only after the confirm step", async () => {
    fake.put(`${A}/${CA}/exam-a.pdf`, "%PDF-a");
    fake.put(`${A}/${CA}/study/mock-1/exam.json`, "{}");
    const signed = await sign(A, CA, "late.pdf", PDF.length);
    fake.putSigned(signed.url!, PDF);
    expect((await store(A).deleteCourse(post({}), CA)).status).toBe(400);
    expect(fake.tables.courses.some((r) => r.id === CA)).toBe(true);

    fake.tables.jobs.push({ ...fake.defaults("jobs"), user_id: A, course_id: CA, kind: "prep", status: "running" });
    expect((await store(A).deleteCourse(post({ confirm: "delete" }), CA)).status).toBe(409);
    fake.tables.jobs[0].status = "done";

    expect((await store(A).deleteCourse(post({ confirm: "delete" }), CB)).status).toBe(404);
    const res = await read(await store(A).deleteCourse(post({ confirm: "delete" }), CA));
    expect(res).toMatchObject({ status: 200, deleted: true });
    expect([...fake.objects.keys()].filter((k) => k.startsWith(`${A}/`))).toEqual([]);
    expect(fake.objects.has(`${B}/${CB}/exam-old.pdf`)).toBe(true);
    expect(fake.tables.courses.map((r) => r.id)).toEqual([CB]);
  });

  it("the bucket limits file size and types as a second line of defence", async () => {
    const sql = await readFile(path.join(process.cwd(), "supabase/migrations/0001_app.sql"), "utf8");
    const bucket = sql.match(/insert into storage\.buckets[^;]*;/)![0];
    expect(bucket).toContain("file_size_limit");
    expect(bucket).toContain(String(FILE_LIMIT_BYTES));
    expect(bucket).toContain("allowed_mime_types");
    expect(bucket).toContain("application/pdf");
  });
});
