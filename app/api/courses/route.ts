import { storeFor } from "@/lib/app/store";

/** "New course" (free): JSON `{ name }`. Local: a sanitised folder under STUDY_ROOT; hosted: a courses row. Returns `{ id, name }` (201). */
export async function POST(request: Request) {
  return storeFor(request).createCourse(request);
}
