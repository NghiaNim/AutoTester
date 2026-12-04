import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { InputFile } from "@/lib/pipeline/types";

export type Workspace = { dir: string; study: string; mockDir(n: number): string };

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
