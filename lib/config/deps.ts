import { existsSync } from "node:fs";
import path from "node:path";
import { loadModelConfig } from "@/lib/config/models";
import { createFileCache } from "@/lib/openrouter/cache";
import { createLlmClient } from "@/lib/openrouter/provider";
import type { PipelineDeps } from "@/lib/pipeline/types";
import { Result, err, ok } from "@/lib/utils/result";

export type DepsOptions = {
  /** Ignore cached model answers. */
  fresh?: boolean;
  /** Refuse further paid calls past this many US dollars. */
  budgetUsd?: number;
  /** Let URL ingestion reach localhost; only the evals' fixture server needs this. */
  allowPrivateHosts?: boolean;
};

/** Reads `.env.local`, the model provider (Azure or OpenRouter), the per-role model config and the on-disk call cache. Shared by every command-line entry. */
export function createDeps(root: string, opts: DepsOptions = {}): Result<PipelineDeps> {
  const envFile = path.join(root, ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const models = loadModelConfig();
  if (models.error !== null) return err(models.error, models.status);
  const llm = createLlmClient(process.env, {
    cache: createFileCache(path.join(root, ".cache", "llm")),
    fresh: opts.fresh,
    budgetUsd: opts.budgetUsd,
  });
  if (llm.error !== null) return err(llm.error, llm.status);
  return ok({ llm: llm.data, models: models.data, allowPrivateHosts: opts.allowPrivateHosts });
}
