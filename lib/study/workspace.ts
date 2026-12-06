import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { InputFile } from "@/lib/pipeline/types";

export type Workspace = { dir: string; study: string; mockDir(n: number): string };

/**
 * Set by the app when a course's files change (added or removed), below the course folder. While it exists the app's
 * "Read my course" runs prep with redo, so outputs a partial run made from the old files are rebuilt; only a prep that
 * finishes removes it (locally the app, hosted the worker).
 */
export const REDO_MARKER = "study/.redo-pending";

const RECORD = ".generated.json";
const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

export function openWorkspace(courseDir: string): Workspace {
  const dir = path.resolve(courseDir);
  const study = path.join(dir, "study");
  return { dir, study, mockDir: (n) => path.join(study, `mock-${n}`) };
}

/** Why a course.json entry cannot be used: an absolute path, or one that resolves outside the course folder. Null when it is inside. */
export function outsideCourse(ws: Workspace, entry: string): string | null {
  const rel = path.relative(ws.dir, path.resolve(ws.dir, entry));
  const outside = path.isAbsolute(entry) || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return outside ? `course.json lists ${entry}, which is outside the course folder` : null;
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

async function readRecord(ws: Workspace): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(path.join(ws.study, RECORD), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Writes a file under `study/` (`file` is relative to it) and records its hash, so a later owner edit can be told from our own output. */
export async function writeGenerated(ws: Workspace, file: string, data: string | Uint8Array): Promise<void> {
  const target = path.join(ws.study, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
  const record = await readRecord(ws);
  record[file] = sha256(data);
  await writeFile(path.join(ws.study, RECORD), JSON.stringify(record, null, 2));
}

/** Writes a file under `study/` as the owner's own: its hash is not recorded, so it counts as edited even if it equals what we generated. */
export async function writeConfirmed(ws: Workspace, file: string, data: string | Uint8Array): Promise<void> {
  const target = path.join(ws.study, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
  const record = await readRecord(ws);
  if (file in record) {
    delete record[file];
    await writeFile(path.join(ws.study, RECORD), JSON.stringify(record, null, 2));
  }
}

/** True when the file exists and is not what we last wrote (or we never wrote it). */
export async function isOwnerEdited(ws: Workspace, file: string): Promise<boolean> {
  const target = path.join(ws.study, file);
  if (!existsSync(target)) return false;
  const recorded = (await readRecord(ws))[file];
  return recorded === undefined || recorded !== sha256(await readFile(target));
}

/** A course file as the pipeline's input; its name is its path below the course folder. */
export async function loadInput(ws: Workspace, file: string): Promise<InputFile> {
  const bytes = new Uint8Array(await readFile(path.join(ws.dir, file)));
  return { name: file, mime: MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", bytes };
}
