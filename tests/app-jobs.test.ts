import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentJob, jobStatus, startJob } from "@/lib/app/jobs";
import type { JobIo } from "@/lib/app/jobs";
import { err, ok } from "@/lib/utils/result";
import { studyIo } from "./helpers/study-course";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "mts-jobs-"));
  (globalThis as Record<string, unknown>).__studyAppJobs = undefined;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function jobIo(): JobIo {
  const { io } = studyIo();
  return { deps: io.deps, cap_usd: 10 };
}
const opts = () => ({ makeIo: () => ok(jobIo()) });
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
};

describe("background jobs", () => {
  it("a second job on the same course is refused while one runs", async () => {
    const g = gate();
    const first = startJob(dir, "prep", async () => (await g.wait, ok(1)), opts());
    expect(first.error).toBeNull();
    const second = startJob(dir, "exam", async () => ok(2), opts());
    expect(second.error).not.toBeNull();
    expect(second.error === null ? 0 : second.status).toBe(409);
    g.open();
    const id = first.data!.id;
    await vi.waitFor(() => expect(jobStatus(dir, id).data?.status).toBe("done"));
    expect(startJob(dir, "exam", async () => ok(2), opts()).error).toBeNull();
  });

  it("progress lines and spend are saved as the job runs", async () => {
    const g = gate();
    const { io: scripted } = studyIo();
    const started = startJob(
      dir,
      "prep",
      async (io) => {
        io.log("reading past exams");
        await g.wait;
        io.log("done reading");
        return ok(null);
      },
      { makeIo: () => ok({ deps: scripted.deps, cap_usd: 7.5 }) },
    );
    const id = started.data!.id;
    const onDisk = JSON.parse(await readFile(path.join(dir, "study", "jobs", `${id}.json`), "utf8"));
    expect(onDisk).toMatchObject({ id, kind: "prep", status: "running", cap_usd: 7.5 });
    expect(onDisk.lines).toEqual(["reading past exams"]);
    expect(typeof onDisk.spent_usd).toBe("number");
    expect(currentJob(dir)?.id).toBe(id);
    g.open();
    await vi.waitFor(() => expect(jobStatus(dir, id).data?.status).toBe("done"));
    const done = jobStatus(dir, id).data!;
    expect(done.lines).toEqual(["reading past exams", "done reading"]);
    expect(done.finished_at).not.toBeNull();
    expect(done.error).toBeNull();
  });

  it("a failed job shows the app's retry sentence instead of CLI instructions", async () => {
    const { data } = startJob(dir, "prep", async () => err("materials.json: deck.pdf: pages 1–10 could not be read: Bad Request. Fix the lecture files listed in course.json and rerun prep.", 502), opts());
    await vi.waitFor(() => expect(jobStatus(dir, data!.id).data?.status).toBe("failed"));
    expect(jobStatus(dir, data!.id).data?.error).toBe("materials.json: deck.pdf: pages 1–10 could not be read: Bad Request. Try again; answers already paid for are reused.");
  });

  it("a job left running by a previous process reads as stopped", async () => {
    const jobs = path.join(dir, "study", "jobs");
    await mkdir(jobs, { recursive: true });
    const old = { id: "old-1", kind: "grade", status: "running", started_at: "2026-01-01T00:00:00.000Z", finished_at: null, lines: ["x"], error: null, spent_usd: 0.4, cap_usd: 10 };
    await writeFile(path.join(jobs, "old-1.json"), JSON.stringify(old));
    expect(jobStatus(dir, "old-1").data?.status).toBe("stopped");
    expect(currentJob(dir)?.status).toBe("stopped");
    // a stopped job does not block a new one
    expect(startJob(dir, "grade", async () => ok(1), opts()).error).toBeNull();
  });

  it("a failed job keeps its error", async () => {
    const a = startJob(dir, "exam", async () => err("the model said no", 502), opts());
    await vi.waitFor(() => expect(jobStatus(dir, a.data!.id).data?.status).toBe("failed"));
    expect(jobStatus(dir, a.data!.id).data?.error).toBe("the model said no");
    const b = startJob(dir, "exam", async () => { throw new Error("boom"); }, opts());
    await vi.waitFor(() => expect(jobStatus(dir, b.data!.id).data?.status).toBe("failed"));
    expect(jobStatus(dir, b.data!.id).data?.error).toContain("boom");
  });

  it("does not start when the deps cannot be made, and ignores ids that escape the folder", () => {
    const r = startJob(dir, "prep", async () => ok(1), { makeIo: () => err("no key", 400) });
    expect(r.error).toBe("no key");
    const bad = jobStatus(dir, "../../x");
    expect(bad.error === null ? 0 : bad.status).toBe(404);
  });

  it("two spellings of the same course folder share one job slot", async () => {
    const g = gate();
    const first = startJob(dir + "/", "prep", async () => (await g.wait, ok(1)), opts());
    expect(first.error).toBeNull();
    const second = startJob(dir, "exam", async () => ok(2), opts());
    expect(second.error === null ? 0 : second.status).toBe(409);
    const id = first.data!.id;
    expect(jobStatus(dir, id).data?.status).toBe("running");
    expect(jobStatus(dir + "/", id).data?.status).toBe("running");
    g.open();
    await vi.waitFor(() => expect(jobStatus(dir, id).data?.status).toBe("done"));
  });

  it("a deps factory that throws gives a readable error and leaves no job", () => {
    const r = startJob(dir, "prep", async () => ok(1), { makeIo: () => { throw new Error("kaput"); } });
    expect(r.error).toContain("could not start");
    expect(r.error).toContain("kaput");
    expect(currentJob(dir)).toBeNull();
    expect(startJob(dir, "prep", async () => ok(1), opts()).error).toBeNull();
  });
});
