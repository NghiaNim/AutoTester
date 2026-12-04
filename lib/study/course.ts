import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const CourseSchema = z.object({
  schema_version: z.literal(1),
  name: z.string().min(1),
  samples: z.array(z.string()).min(1),
  materials: z.array(z.string()).min(1),
});
export type Course = z.infer<typeof CourseSchema>;

const EXTENSIONS = new Set([".pdf", ".docx", ".pptx", ".png", ".jpg", ".jpeg"]);
const SAMPLE_WORDS = /\b(exam|midterm|final|quiz|test|practice)\b/i;
export const STUDY_DIR = "study";

/** "sample" for a past exam, "material" for lecture material, null for a file the course ignores. Names use `/` below the course folder. */
export function classify(fileName: string): "sample" | "material" | null {
  const parts = fileName.split(/[\\/]/);
  const base = parts[parts.length - 1]!;
  if (parts.some((p) => p.startsWith("."))) return null;
  if (parts[0] === STUDY_DIR && parts.length > 1) return null;
  if (fileName === "course.json" || !EXTENSIONS.has(path.extname(base).toLowerCase())) return null;
  return SAMPLE_WORDS.test(base.replace(/[-_.]/g, " ")) ? "sample" : "material";
}

async function listFiles(root: string, rel = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, rel), { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.name.startsWith(".") || (rel === "" && entry.name === STUDY_DIR)) continue;
    if (entry.isDirectory()) out.push(...(await listFiles(root, name)));
    else if (entry.isFile()) out.push(name);
  }
  return out;
}

/** Builds a course from the folder's files when it has no course.json. The name is the folder's name; both lists are sorted by name. */
export async function discoverCourse(dir: string): Promise<Course> {
  const files = (await listFiles(dir)).sort();
  return {
    schema_version: 1,
    name: path.basename(path.resolve(dir)),
    samples: files.filter((f) => classify(f) === "sample"),
    materials: files.filter((f) => classify(f) === "material"),
  };
}

/** Files in the course folder that no stage reads, for the owner to see. Hidden files, course.json and study/ are not listed. */
export async function ignoredFiles(dir: string): Promise<string[]> {
  return (await listFiles(dir)).filter((f) => f !== "course.json" && classify(f) === null).sort();
}

/** A course.json entry in the form `listFiles` gives names: `/` between folders, no `./`. */
const entryName = (entry: string) => path.posix.normalize(entry.replace(/\\/g, "/"));

/** Supported files in the course folder that course.json lists neither as a past exam nor as material, so no stage uses them. */
export async function unlistedFiles(dir: string, course: Course): Promise<string[]> {
  const listed = new Set([...course.samples, ...course.materials].map(entryName));
  return (await listFiles(dir)).filter((f) => classify(f) !== null && !listed.has(f)).sort();
}

const PHOTO_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

/** The past exams course.json lists that are photos (PNG or JPEG). */
export function photoSamples(course: Course): string[] {
  return course.samples.filter((f) => PHOTO_EXTENSIONS.has(path.extname(f).toLowerCase()));
}
