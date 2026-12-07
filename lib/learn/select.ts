import { MaterialSetSchema } from "@/lib/schemas";
import type { MaterialSet } from "@/lib/schemas";
import { shortHash } from "@/lib/utils/hash";
import { Result, err, ok } from "@/lib/utils/result";

/**
 * The material set cut down to the slides the learner chose. Topics keep only their chosen slides and are weighted
 * by how many they keep, so a quiz follows the selection rather than the whole course.
 */
export function narrowMaterials(set: MaterialSet, chunkIds: string[]): Result<MaterialSet> {
  const chosen = new Set(chunkIds);
  if (chosen.size === 0) return err("Choose at least one slide to be quizzed on", 400);
  const known = new Set(set.chunks.map((c) => c.id));
  const unknown = [...chosen].filter((id) => !known.has(id));
  if (unknown.length > 0) return err(`Unknown slide${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`, 400);

  const chunks = set.chunks.filter((c) => chosen.has(c.id));
  const topics = set.topics
    .map((t) => ({ ...t, chunk_ids: t.chunk_ids.filter((id) => chosen.has(id)) }))
    .filter((t) => t.chunk_ids.length > 0)
    .map((t) => ({ ...t, weight: t.chunk_ids.length, excluded: false }));
  const parsed = MaterialSetSchema.safeParse({
    schema_version: 1,
    id: `${set.id}-sel-${shortHash(chunks.map((c) => c.id))}`,
    chunks,
    topics,
    topic_list_only: false,
  });
  if (!parsed.success) return err(`The chosen slides do not form a valid material set: ${parsed.error.message}`, 500);
  return ok(parsed.data);
}
