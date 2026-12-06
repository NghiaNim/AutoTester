import { jobAction, makeMockAction, prepAction } from "@/lib/app/actions";
import { addFileAction, courseFilesView, createCourseAction, deleteCourseAction, removeFileAction, renameCourseAction } from "@/lib/app/course-files";
import { coursePage } from "@/lib/app/course-page";
import { listCourses } from "@/lib/app/courses";
import { mockPage, startAction, timeUpAction } from "@/lib/app/mock";
import { confirmAction, fileAction, gradeAction, readAction, removeUploadAction, reportPage, reviewPage, submitPage, uploadAction } from "@/lib/app/submit";
import type { SubmitEnv } from "@/lib/app/submit";
import type { CourseStore } from "@/lib/app/store/types";
import { readSpendCap } from "@/lib/study/args";

/** The local store's environment: the actions' one (courses under `root`), plus the folder whose .env.local sets the spend cap. */
export type FolderEnv = SubmitEnv & { capRoot: string };

/** Hosted only: direct-to-Storage uploads (the local app takes files on its multipart routes) and cancelling a queued job. */
const localOnly = () => Response.json({ error: "Not used by the local app." }, { status: 404, headers: { "cache-control": "no-store" } });

/** Local mode: the course folders, through the same functions the local app has always used. */
export function folderStore(env: FolderEnv): CourseStore {
  const { root, capRoot } = env;
  return {
    mode: "local",
    listCourses: () => listCourses(root),
    coursePage: (course) => coursePage(root, course, capRoot),
    mockPage: (course, rawN) => mockPage(root, course, rawN),
    submitPage: (course, rawN) => submitPage(root, course, rawN),
    reviewPage: (course, rawN) => reviewPage(root, course, rawN),
    reportPage: (course, rawN) => reportPage(root, course, rawN),
    spendCap: async () => {
      const cap = readSpendCap(capRoot);
      return cap.error === null ? { usd: cap.data } : { error: cap.error };
    },
    courseFiles: (course) => courseFilesView(root, course),
    createCourse: (request) => createCourseAction(request, env),
    renameCourse: (request, course) => renameCourseAction(request, course, env),
    deleteCourse: (request, course) => deleteCourseAction(request, course, env),
    addFile: (request, course) => addFileAction(request, course, env),
    removeFile: (request, course) => removeFileAction(request, course, env),
    signFile: async () => localOnly(),
    finishFile: async () => localOnly(),
    signUpload: async () => localOnly(),
    finishUpload: async () => localOnly(),
    prep: (request, course) => prepAction(request, course, env),
    makeMock: (request, course) => makeMockAction(request, course, env),
    job: async (course, id) => jobAction(course, id, env),
    cancelJob: async () => localOnly(),
    read: (request, course, rawN) => readAction(request, course, rawN, env),
    grade: (request, course, rawN) => gradeAction(request, course, rawN, env),
    confirm: (request, course, rawN) => confirmAction(request, course, rawN, env),
    start: (request, course, rawN) => startAction(request, course, rawN, env),
    timeUp: (request, course, rawN) => timeUpAction(request, course, rawN, env),
    file: (course, rawN, name) => fileAction(course, rawN, name, env),
    upload: (request, course, rawN) => uploadAction(request, course, rawN, env),
    removeUpload: (request, course, rawN) => removeUploadAction(request, course, rawN, env),
  };
}
