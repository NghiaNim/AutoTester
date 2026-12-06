import { studyMode } from "@/lib/app/store/types";

/**
 * Runs once when a Next server starts. A deployment whose STUDY_MODE is wrong stops here with a clear message instead of
 * serving: in particular the local app (STUDY_MODE unset) on Vercel, which would have no sign-in and no course storage.
 */
export function register(): void {
  const mode = studyMode(process.env);
  if (mode.error !== null) throw new Error(mode.error);
}
