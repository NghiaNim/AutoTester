import { z } from "zod";
import type { AnswerKey, CorrectAnswer, ExamQuestion, MaterialSet, StyleProfile } from "@/lib/schemas";
import type { PipelineDeps } from "@/lib/pipeline";
import { NEAR_DUPLICATE, similarity } from "@/lib/pipeline/similarity";
import { loadPrompt } from "@/lib/prompts/load";
import { tagged } from "./tagged";
import { need } from "./types";

/** What E5 reads from an exam-set entry (an `ExamSetEntry` fits). */
export type GroundingEntry = {
  pack: {
    manifest: { id: string; sample_subject: string; materials: { subject: string } };
    topics: { id: string; name: string }[];
  };
  form: string;
  generation: number;
  style: Pick<StyleProfile, "exemplars">;
  materials: Pick<MaterialSet, "chunks" | "topics">;
  exam: { general_knowledge: boolean; questions: ExamQuestion[] };
  key: AnswerKey;
};

export const GroundingVerdictSchema = z.object({
  supported: z.boolean(),
  reason: z.string(),
});

export const TopicClassificationSchema = z.object({
  topic_id: z.string().min(1),
  subject: z.enum(["materials", "samples", "neither"]),
});

export const MAX_VERSION_OVERLAP = 0.15;
export const JUDGE_CHECK_SIZE = 10;

const label = (e: GroundingEntry) => `${e.pack.manifest.id}/${e.form}/v${e.generation}`;

/** The whole question as a reader sees it: stem, options, matching lists and parts. */
export function questionText(q: ExamQuestion): string {
  const lists = [...(q.options ?? []), ...(q.matching?.left ?? []), ...(q.matching?.right ?? [])];
  return [q.prompt_md, ...lists.map((o) => `${o.label}. ${o.text_md}`), ...(q.parts ?? []).map((p) => `${p.label}. ${p.prompt_md}`)].join("\n");
}

function describeAnswer(q: ExamQuestion, answer: CorrectAnswer): string {
  switch (answer.kind) {
    case "option": {
      const option = q.options?.find((o) => o.label === answer.label);
      return option ? `Option ${answer.label}: ${option.text_md}` : `Option ${answer.label}`;
    }
    case "numeric":
      return `${answer.value} (tolerance ${answer.tolerance})${answer.unit ? ` ${answer.unit}` : ""}`;
    case "accepted":
      return answer.answers.join(" | ");
    case "matching":
      return answer.pairs.map((p) => `${p.left} -> ${p.right}`).join("; ");
    case "open":
      return "(open-ended; see the reference solution)";
  }
}

function keyedAnswer(entry: GroundingEntry, q: ExamQuestion): string {
  const key = entry.key.entries.find((k) => k.number === q.number);
  if (!key) return "(no key entry)";
  return `${describeAnswer(q, key.answer)}\n\nReference solution:\n${key.reference_solution_md}`;
}

function chunkText(chunks: { id: string; text: string }[]): string {
  return chunks.map((c) => tagged("chunk", c.text, { id: c.id })).join("\n\n");
}

function citedChunks(entry: GroundingEntry, q: ExamQuestion) {
  const cited = new Set(q.source_chunk_ids);
  return entry.materials.chunks.filter((c) => cited.has(c.id));
}

async function judge(entry: GroundingEntry, q: ExamQuestion, chunks: { id: string; text: string }[], deps: PipelineDeps, where: string) {
  const prompt = await loadPrompt("judge-grounding", 2);
  const text = `Source chunks:\n${chunkText(chunks)}\n\nQuestion:\n${tagged("question", questionText(q))}\n\nKeyed answer:\n${tagged("keyed_answer", keyedAnswer(entry, q))}`;
  const result = await deps.llm.structured({
    role: "judge",
    model: deps.models.judge.model,
    temperature: deps.models.judge.temperature,
    system: prompt.text,
    user: [{ type: "text", text }],
    schema: GroundingVerdictSchema,
    schema_name: "grounding_verdict",
    prompt_version: prompt.version,
  });
  return need(result, `grounding judge (${where})`).value;
}

export type GroundingRow = { pack: string; form: string; generation: number; number: number; supported: boolean; reason: string };

/** Questions of exams written from a topic list; they have no chunks to cite, so (a) does not judge them. */
export function generalKnowledgeQuestions(entries: GroundingEntry[]): number {
  return entries.filter((e) => e.exam.general_knowledge).reduce((n, e) => n + e.exam.questions.length, 0);
}

/** (a) The judge sees only the question's cited chunks, the question and the keyed answer. */
export async function groundingVerdicts(entries: GroundingEntry[], deps: PipelineDeps): Promise<GroundingRow[]> {
  const rows: GroundingRow[] = [];
  for (const entry of entries) {
    if (entry.exam.general_knowledge) continue;
    for (const q of entry.exam.questions) {
      const chunks = citedChunks(entry, q);
      const verdict =
        chunks.length === 0
          ? { supported: false, reason: "cites no source chunk" }
          : await judge(entry, q, chunks, deps, `${label(entry)} question ${q.number}`);
      rows.push({ pack: entry.pack.manifest.id, form: entry.form, generation: entry.generation, number: q.number, ...verdict });
    }
  }
  return rows;
}

async function classify(entry: GroundingEntry, q: ExamQuestion, deps: PipelineDeps) {
  const prompt = await loadPrompt("classify-topic", 2);
  const topics = entry.pack.topics.map((t) => `- ${t.id}: ${t.name}`).join("\n");
  const text =
    `Topics:\n${topics}\n\nMaterials subject: ${entry.pack.manifest.materials.subject}\nSamples subject: ${entry.pack.manifest.sample_subject}\n\nQuestion:\n${tagged("question", questionText(q))}`;
  const result = await deps.llm.structured({
    role: "judge",
    model: deps.models.judge.model,
    temperature: deps.models.judge.temperature,
    system: prompt.text,
    user: [{ type: "text", text }],
    schema: TopicClassificationSchema,
    schema_name: "topic_classification",
    prompt_version: prompt.version,
  });
  const value = need(result, `topic classifier (${label(entry)} question ${q.number})`).value;
  const known = entry.pack.topics.some((t) => t.id === value.topic_id);
  return { topic_id: known ? value.topic_id : "none", subject: value.subject };
}

export type CoverageRow = { pack: string; form: string; generation: number; covered: number; total: number };

/** (b) Topics with at least one question, measured only on exams with at least as many questions as topics. */
export async function topicCoverage(entries: GroundingEntry[], deps: PipelineDeps): Promise<CoverageRow[]> {
  const rows: CoverageRow[] = [];
  for (const entry of entries) {
    const total = entry.pack.topics.length;
    if (total === 0 || entry.exam.questions.length < total) continue;
    const hit = new Set<string>();
    for (const q of entry.exam.questions) {
      const { topic_id } = await classify(entry, q, deps);
      if (topic_id !== "none") hit.add(topic_id);
    }
    rows.push({ pack: entry.pack.manifest.id, form: entry.form, generation: entry.generation, covered: hit.size, total });
  }
  return rows;
}

export type SampleProblem = { pack: string; form: string; generation: number; number: number; reason: string };

/** (c) Questions on the samples' subject, or near-duplicates of a style exemplar. */
export async function sampleProblems(entries: GroundingEntry[], deps: PipelineDeps): Promise<SampleProblem[]> {
  const problems: SampleProblem[] = [];
  for (const entry of entries) {
    for (const q of entry.exam.questions) {
      const base = { pack: entry.pack.manifest.id, form: entry.form, generation: entry.generation, number: q.number };
      const text = questionText(q);
      const { subject } = await classify(entry, q, deps);
      if (subject === "samples") problems.push({ ...base, reason: `about the sample subject (${entry.pack.manifest.sample_subject}), not the materials` });
      const copied = entry.style.exemplars.map((e) => similarity(text, e.text)).reduce((a, b) => Math.max(a, b), 0);
      if (copied >= NEAR_DUPLICATE) problems.push({ ...base, reason: `near-duplicate of a sample exemplar (similarity ${copied.toFixed(2)})` });
    }
  }
  return problems;
}

export type OverlapRow = { pack: string; form: string; share: number; count: string };

/** (d) The share of generation 2 questions that are near-duplicates of any generation 1 question, per pack and form. */
export function versionOverlap(entries: GroundingEntry[]): OverlapRow[] {
  const rows: OverlapRow[] = [];
  const groups = new Map<string, { pack: string; form: string }>();
  for (const e of entries) groups.set(`${e.pack.manifest.id}\0${e.form}`, { pack: e.pack.manifest.id, form: e.form });
  for (const { pack, form } of groups.values()) {
    const same = entries.filter((e) => e.pack.manifest.id === pack && e.form === form);
    const v1 = same.find((e) => e.generation === 1);
    const v2 = same.find((e) => e.generation === 2);
    if (!v1 || !v2) continue;
    const earlier = v1.exam.questions.map(questionText);
    const later = v2.exam.questions.map(questionText);
    const dupes = later.filter((t) => earlier.some((o) => similarity(t, o) >= NEAR_DUPLICATE)).length;
    rows.push({ pack, form, share: later.length === 0 ? 0 : dupes / later.length, count: `${dupes}/${later.length}` });
  }
  return rows;
}

export type JudgeCheck = {
  own: { supported: number; total: number };
  foreign: { unsupported: number; total: number };
  failures: string[];
};

/**
 * The judge's own check: each sampled question shown with its own cited chunks must be judged supported,
 * and with the cited chunks of a question from another pack (or, in a one-pack run, chunks of the same
 * materials outside the question's topic and citations) unsupported.
 */
export async function judgeCheck(entries: GroundingEntry[], deps: PipelineDeps): Promise<JudgeCheck> {
  const candidates = entries.filter((e) => !e.exam.general_knowledge).flatMap((entry) =>
    entry.exam.questions.filter((q) => citedChunks(entry, q).length > 0).map((q) => ({ entry, q })),
  );
  const step = Math.max(1, candidates.length / JUDGE_CHECK_SIZE);
  const picked = Array.from({ length: Math.min(JUDGE_CHECK_SIZE, candidates.length) }, (_, i) => candidates[Math.floor(i * step)]!);

  const result: JudgeCheck = { own: { supported: 0, total: 0 }, foreign: { unsupported: 0, total: 0 }, failures: [] };
  // Each pick of a pack is shown the next question of another pack, so the foreign side is not one question's chunks every time.
  const othersSeen = new Map<string, number>();
  for (const { entry, q } of picked) {
    const where = `${label(entry)} question ${q.number}`;
    const own = await judge(entry, q, citedChunks(entry, q), deps, `judge check, own chunks, ${where}`);
    result.own.total += 1;
    if (own.supported) result.own.supported += 1;
    else result.failures.push(`judge check: ${where} with its own chunks was judged unsupported (${own.reason})`);

    const packId = entry.pack.manifest.id;
    const others = candidates.filter((c) => c.entry.pack.manifest.id !== packId);
    const turn = othersSeen.get(packId) ?? 0;
    othersSeen.set(packId, turn + 1);
    const other = others.length > 0 ? others[turn % others.length] : undefined;
    let foreign: { id: string; text: string }[];
    if (other) foreign = citedChunks(other.entry, other.q);
    else {
      const cited = new Set(q.source_chunk_ids);
      const topic = entry.materials.topics.find((t) => t.id === q.topic_id);
      const near = new Set(topic?.chunk_ids ?? []);
      const own = citedChunks(entry, q);
      const about = `${questionText(q)}\n${keyedAnswer(entry, q)}`;
      foreign = entry.materials.chunks
        .filter((c) => !cited.has(c.id) && !near.has(c.id) && own.every((o) => similarity(c.text, o.text) < NEAR_DUPLICATE))
        .map((c) => ({ c, score: similarity(c.text, about) }))
        .sort((a, b) => a.score - b.score || (a.c.id < b.c.id ? -1 : 1))
        .slice(0, q.source_chunk_ids.length)
        .map((x) => x.c);
    }
    if (foreign.length === 0) continue;
    const away = await judge(entry, q, foreign, deps, `judge check, foreign chunks, ${where}`);
    result.foreign.total += 1;
    if (!away.supported) result.foreign.unsupported += 1;
    else result.failures.push(`judge check: ${where} with other chunks was judged supported (${away.reason})`);
  }
  return result;
}
