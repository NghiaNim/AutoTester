import { connection } from "next/server";
import { chunkPositions, slideOf } from "@/lib/learn/outline";
import { renderMarkdownForWeb as renderMarkdown } from "@/lib/render/markdown";
import { learnGuard, learnStore } from "@/lib/services/learn-context";

/** One slide: where it is, the material it came from and the text the app read from it. */
export async function GET(request: Request, { params }: { params: Promise<{ chunkId: string }> }) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  const { chunkId } = await params;
  const store = learnStore();
  const set = await store.materialSet();
  const chunk = set?.chunks.find((c) => c.id === chunkId);
  if (!set || !chunk) return Response.json({ error: "No such slide" }, { status: 404 });
  const slide = slideOf(chunk, chunkPositions(set));
  const material = (await store.library()).materials.find((m) => m.name === slide.file) ?? null;
  const topic = set.topics.find((t) => t.chunk_ids.includes(chunkId)) ?? null;
  return Response.json({
    slide,
    material,
    topic: topic ? { id: topic.id, name: topic.name, unit: topic.unit } : null,
    text_html: renderMarkdown(chunk.text),
  });
}
