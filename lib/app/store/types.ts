import type { CoursePage } from "@/lib/app/course-page";
import type { CourseSummary } from "@/lib/app/courses";
import type { MockPage } from "@/lib/app/mock";
import type { ReportPage, ReviewPage, SubmitPage } from "@/lib/app/submit";
import { Result, err, ok } from "@/lib/utils/result";

/** `local`: courses are folders on this computer. `hosted`: courses are Supabase rows and Storage objects of the signed-in user. */
export type StudyMode = "local" | "hosted";

/** The most one paid job may spend, as the paid buttons show it; an error turns the buttons off. */
export type SpendCap = { usd: number } | { error: string };

/**
 * Everything the screens and API routes read and do, for one viewer. One implementation per mode: `folder.ts` wraps the
 * local app's folder functions unchanged; `supabase.ts` does the same against Supabase as the signed-in user.
 *
 * Screen reads return null when the course or mock is not there for this viewer (also: not signed in, hosted).
 * Route methods return the HTTP response (hosted: 401 without a session, 404 for a course the user does not own).
 * `course` is the URL id (a folder name locally, a course UUID hosted); `rawN` is the mock number as it came in the URL.
 */
export interface CourseStore {
  readonly mode: StudyMode;

  // Screens.
  /** Null when no one is signed in (hosted). */
  listCourses(): Promise<CourseSummary[] | null>;
  coursePage(course: string): Promise<CoursePage | null>;
  mockPage(course: string, rawN: string): Promise<MockPage | null>;
  submitPage(course: string, rawN: string): Promise<SubmitPage | null>;
  reviewPage(course: string, rawN: string): Promise<ReviewPage | null>;
  reportPage(course: string, rawN: string): Promise<ReportPage | null>;
  spendCap(): Promise<SpendCap>;

  // Routes: paid jobs (start, status).
  prep(request: Request, course: string): Promise<Response>;
  makeMock(request: Request, course: string): Promise<Response>;
  job(course: string, id: string): Promise<Response>;
  read(request: Request, course: string, rawN: string): Promise<Response>;
  grade(request: Request, course: string, rawN: string): Promise<Response>;
  confirm(request: Request, course: string, rawN: string): Promise<Response>;

  // Routes: the attempt (free).
  start(request: Request, course: string, rawN: string): Promise<Response>;
  timeUp(request: Request, course: string, rawN: string): Promise<Response>;

  // Routes: files and uploads (free).
  file(course: string, rawN: string, name: string): Promise<Response>;
  upload(request: Request, course: string, rawN: string): Promise<Response>;
  removeUpload(request: Request, course: string, rawN: string): Promise<Response>;
}

/** The mode from STUDY_MODE: unset or `local` is local, `hosted` is hosted, anything else is refused. */
export function studyMode(env: Record<string, string | undefined>): Result<StudyMode> {
  const raw = env.STUDY_MODE?.trim().toLowerCase() ?? "";
  if (raw === "" || raw === "local") return ok("local");
  if (raw === "hosted") return ok("hosted");
  return err(`STUDY_MODE must be "local" or "hosted", got "${env.STUDY_MODE}".`, 500);
}
