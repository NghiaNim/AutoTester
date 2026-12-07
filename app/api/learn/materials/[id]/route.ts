import { after, connection } from "next/server";
import { learnDeps, learnGuard, learnStore } from "@/lib/services/learn-context";
import { organizeSoon } from "@/lib/services/learn";

type Context = { params: Promise<{ id: string }> };

/** The uploaded file itself, for the slide viewer. */
export async function GET(request: Request, { params }: Context) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  const { id } = await params;
  const found = await learnStore().materialFile(id);
  if (!found) return Response.json({ error: "No such material" }, { status: 404 });
  return new Response(Buffer.from(found.bytes), {
    headers: {
      "Content-Type": found.material.mime,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(found.material.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    },
  });
}

/** Deletes a material and reorganizes what is left. */
export async function DELETE(request: Request, { params }: Context) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  const deps = learnDeps();
  if (deps.error !== null) return Response.json({ error: deps.error }, { status: deps.status });
  const { id } = await params;
  const store = learnStore();
  if (!(await store.removeMaterial(id))) return Response.json({ error: "No such material" }, { status: 404 });
  await store.setOrganize({ state: "running", error: null });
  after(() => organizeSoon(store, learnDeps));
  return new Response(null, { status: 204 });
}
