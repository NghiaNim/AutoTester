import path from "node:path";
import { after, connection } from "next/server";
import { learnDeps, learnGuard, learnStore } from "@/lib/services/learn-context";
import { organizeSoon } from "@/lib/services/learn";

const MAX_BYTES = 100 * 1024 * 1024;
const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** Saves uploaded files (form field `files`) and organizes the library in the background. */
export async function POST(request: Request) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  const deps = learnDeps();
  if (deps.error !== null) return Response.json({ error: deps.error }, { status: deps.status });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Send the files as a multipart form with the field \"files\"" }, { status: 400 });
  }
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) return Response.json({ error: "No files were sent" }, { status: 400 });
  for (const f of files) {
    const ext = path.extname(f.name).toLowerCase();
    if (!TYPES[ext]) return Response.json({ error: `${f.name}: use PDF, PowerPoint (.pptx), Word (.docx) or a picture (PNG, JPEG, GIF, WebP)` }, { status: 415 });
    if (f.size > MAX_BYTES) return Response.json({ error: `${f.name} is over 100 MB` }, { status: 413 });
    if (f.size === 0) return Response.json({ error: `${f.name} is empty` }, { status: 400 });
  }
  const store = learnStore();
  const added = [];
  for (const f of files) {
    added.push(await store.addMaterial({ name: f.name, mime: TYPES[path.extname(f.name).toLowerCase()]!, bytes: new Uint8Array(await f.arrayBuffer()) }));
  }
  await store.setOrganize({ state: "running", error: null });
  after(() => organizeSoon(store, learnDeps));
  return Response.json({ added }, { status: 202 });
}
