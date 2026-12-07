import { existsSync } from "node:fs";
import path from "node:path";
import { courseDir, courseOverview } from "@/lib/app/courses";
import type { CourseOverview } from "@/lib/app/courses";
import { currentJob } from "@/lib/app/jobs";
import type { Job } from "@/lib/app/jobs";
import { formatPoints, sectionPoints, typeRuns } from "@/lib/schemas";
import type { StyleProfile } from "@/lib/schemas";
import { readSpendCap } from "@/lib/study/args";
import { openWorkspace } from "@/lib/study/workspace";

/** The paid steps a course page offers: reading the course (prep) until it is ready, then making mocks. */
export type CourseAction = "prep" | "make_mock";

export type CoursePage = {
  id: string;
  /** Shown instead of the id when set (hosted courses: the id is a UUID). */
  name?: string;
  /** Null until the course has been read (prep). */
  overview: CourseOverview | null;
  actions: CourseAction[];
  cap: { usd: number } | { error: string };
  /** The latest job on the course, running or finished. */
  job: Job | null;
  /** A "make the next mock" job is running, so the next mock is on its way. */
  being_made: boolean;
};

/** course.json and past-questions.json: the files `exam` needs besides the style and materials the overview reads. */
function examInputsPresent(dir: string): boolean {
  const ws = openWorkspace(dir);
  return existsSync(path.join(ws.dir, "course.json")) && existsSync(path.join(ws.study, "past-questions.json"));
}

/** True when every file `exam` needs is there and readable, so a mock can be made (prep has finished). */
export async function readyForMocks(dir: string): Promise<boolean> {
  return examInputsPresent(dir) && (await courseOverview(dir)).error === null;
}

/**
 * A page's `[course]` param arrives still percent-encoded (route handlers get it decoded), so decode it once.
 * A string that is not valid percent-encoding is kept as it is; courseDir still checks the result against the root.
 */
export function courseIdFromPageParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Everything the course screen shows, read from the folder; null when the id is not a course under the root. */
export async function coursePage(root: string, id: string, capRoot: string): Promise<CoursePage | null> {
  const dir = courseDir(root, id);
  if (!dir) return null;
  const overview = await courseOverview(dir);
  const ready = overview.error === null && examInputsPresent(dir);
  const cap = readSpendCap(capRoot);
  const job = currentJob(dir);
  return {
    id,
    overview: overview.error === null ? overview.data : null,
    actions: ready ? ["make_mock"] : ["prep"],
    cap: cap.error === null ? { usd: cap.data } : { error: cap.error },
    job,
    being_made: job !== null && job.kind === "exam" && job.status === "running",
  };
}

export type TypeCount = { label: string; count: number; points: number };
export type StyleSummary = {
  name: string;
  minutes: number;
  total_points: number;
  paper: string;
  sections: { title: string; points: number; runs: TypeCount[] }[];
  question_types: TypeCount[];
};

const typeLabel = (type: string) => type.replace(/_/g, " ");
const round = (n: number) => Number(formatPoints(n));

/** The shape of the course's tests, as the course screen lists it. */
/**
 * Each topic's weight as its share of all the topics' weights, in whole percent ("12%", "<1%" for a sliver), keyed by
 * topic id. Null when the weights are all equal (or missing), since they then say nothing.
 */
export function topicShares(topics: { id: string; title: string; weight?: number }[]): Record<string, string> | null {
  const weights = topics.map((t) => t.weight ?? 0);
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || new Set(weights).size < 2) return null;
  return Object.fromEntries(
    topics.map((t, i) => {
      const pct = (weights[i]! / total) * 100;
      return [t.id, pct > 0 && pct < 0.5 ? "<1%" : `${Math.round(pct)}%`];
    }),
  );
}

export function styleSummary(style: StyleProfile): StyleSummary {
  const overall = new Map<string, TypeCount>();
  const sections = style.sections.map((section) => {
    const points = sectionPoints(section);
    let at = 0;
    const runs = typeRuns(section).map((run) => {
      const slots = section.questions.slice(at, at + run.count);
      at += run.count;
      const runPoints = round(slots.reduce((t, q) => t + q.points, 0));
      const label = typeLabel(run.type);
      const total = overall.get(label) ?? { label, count: 0, points: 0 };
      overall.set(label, { label, count: total.count + run.count, points: round(total.points + runPoints) });
      return { label, count: run.count, points: runPoints };
    });
    const title = section.title_template.replace(/\{points\}/g, formatPoints(points)).replace(/\{topic\}/g, "[topic]");
    return { title, points: round(points), runs };
  });
  const { paper_size, columns } = style.layout;
  return {
    name: style.name,
    minutes: style.time_limit.minutes,
    total_points: style.total_points.value,
    paper: `${paper_size} paper, ${columns} column${columns === 1 ? "" : "s"}`,
    sections,
    question_types: [...overall.values()],
  };
}
