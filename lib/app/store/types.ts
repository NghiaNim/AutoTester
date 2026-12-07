import type { CourseFilesView } from "@/lib/app/course-files";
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
  /** The course's own files (past exams, lecture files) and whether they can still be changed. */
  courseFiles(course: string): Promise<CourseFilesView | null>;

  // Routes: the course itself (free). Create answers 201 `{ id, name }`; rename 200 `{ id, name }` (a local id may change).
  createCourse(request: Request): Promise<Response>;
  renameCourse(request: Request, course: string): Promise<Response>;
  /** Needs `{ confirm: "delete" }`. Local: the folder moves to STUDY_ROOT/.trash/. Hosted: Storage objects, then the row. */
  deleteCourse(request: Request, course: string): Promise<Response>;
  /** One past exam or lecture file (multipart: file, kind "exam" | "lecture"), saved under a server-made name. */
  addFile(request: Request, course: string): Promise<Response>;
  removeFile(request: Request, course: string): Promise<Response>;

  // Routes: hosted uploads go straight to Storage (a Vercel function takes at most ~4.5 MB per request). Sign (JSON) answers
  // `{ id, url, content_type }`: the browser PUTs the file to `url` with that content type, then calls finish with `{ id }`,
  // which checks the stored object and moves it into place (or deletes it). Local mode answers 404: it uses the multipart routes.
  signFile(request: Request, course: string): Promise<Response>;
  finishFile(request: Request, course: string): Promise<Response>;
  signUpload(request: Request, course: string, rawN: string): Promise<Response>;
  finishUpload(request: Request, course: string, rawN: string): Promise<Response>;

  // Routes: paid jobs (start, status).
  prep(request: Request, course: string): Promise<Response>;
  makeMock(request: Request, course: string): Promise<Response>;
  job(course: string, id: string): Promise<Response>;
  /** Hosted: stops a job no worker has claimed yet (queued -> stopped); 409 once it runs. Local mode answers 404. */
  cancelJob(request: Request, course: string, id: string): Promise<Response>;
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

/**
 * The mode from STUDY_MODE: unset or `local` is local, `hosted` is hosted, anything else is refused. Local mode is refused
 * on Vercel (VERCEL is set there): the local app keeps courses in folders on its own computer and has no sign-in.
 */
export function studyMode(env: Record<string, string | undefined>): Result<StudyMode> {
  const raw = env.STUDY_MODE?.trim().toLowerCase() ?? "";
  if (raw === "" || raw === "local") {
    if (env.VERCEL?.trim()) return err("This is Vercel (VERCEL is set) but STUDY_MODE is not hosted. Set STUDY_MODE=hosted in the project's environment variables and redeploy; the local app cannot run on Vercel.", 500);
    return ok("local");
  }
  if (raw === "hosted") return ok("hosted");
  return err(`STUDY_MODE must be "local" or "hosted", got "${env.STUDY_MODE}".`, 500);
}
