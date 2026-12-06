import { Result, err, ok } from "@/lib/utils/result";

export const MODEL_ROLES = ["extract", "write", "solve", "read", "grade", "judge"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export type RoleConfig = { model: string; temperature: number };
export type ModelConfig = Record<ModelRole, RoleConfig>;
type Env = Record<string, string | undefined>;

/**
 * Provisional until M3 picks each role by eval score (see DECISIONS.md).
 * Every ID was present in the OpenRouter catalogue on 2026-11-12. Extract and read moved from
 * gemini-4-carbon to gemini-4-hydrogen on 2026-11-27 (see DECISIONS.md).
 */
export const PROVISIONAL_MODELS: ModelConfig = {
  extract: { model: "google/gemini-4-hydrogen", temperature: 0 },
  write: { model: "anthropic/claude-sonnet-5.5", temperature: 0.7 },
  solve: { model: "openai/gpt-6.1-sol", temperature: 0 },
  read: { model: "google/gemini-4-hydrogen", temperature: 0 },
  grade: { model: "anthropic/claude-sonnet-5.5", temperature: 0.1 },
  judge: { model: "openai/gpt-6.1-sol", temperature: 0 },
};

/**
 * The cheap preset used when the provider is Azure AI Foundry. Provisional until the evals pick each role (see DECISIONS.md).
 * The part after the slash is the Azure deployment or model name; the family before it drives the different-family rule.
 * DeepSeek-V4.1-Flash is a deployment in the owner's Foundry project (vision and strict JSON schema checked live on 2026-12-06);
 * gpt-5-mini is called without a deployment and fails with a readable "not ready" error until its instant-inference quota is ready.
 */
export const AZURE_MODELS: ModelConfig = {
  extract: { model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0 },
  write: { model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0.7 },
  solve: { model: "openai/gpt-5-mini", temperature: 0 },
  read: { model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0 },
  grade: { model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0.1 },
  judge: { model: "openai/gpt-5-mini", temperature: 0 },
};

export const LLM_PROVIDERS = ["azure", "openrouter"] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/** `LLM_PROVIDER` when set; otherwise Azure when `AZURE_FOUNDRY_KEY` is set, else OpenRouter. */
export function resolveProvider(env: Env = process.env): Result<LlmProvider> {
  const named = env.LLM_PROVIDER?.trim().toLowerCase();
  if (named) {
    if ((LLM_PROVIDERS as readonly string[]).includes(named)) return ok(named as LlmProvider);
    return err(`LLM_PROVIDER must be "azure" or "openrouter", got "${env.LLM_PROVIDER}"`, 400);
  }
  return ok(env.AZURE_FOUNDRY_KEY?.trim() ? "azure" : "openrouter");
}

export function modelFamily(modelId: string): string {
  return modelId.split("/")[0]?.toLowerCase() ?? "";
}

export function loadModelConfig(env: Env = process.env): Result<ModelConfig> {
  const provider = resolveProvider(env);
  if (provider.error !== null) return err(provider.error, provider.status);
  const preset = provider.data === "azure" ? AZURE_MODELS : PROVISIONAL_MODELS;
  const config = {} as ModelConfig;
  for (const role of MODEL_ROLES) {
    const override = env[`MODEL_${role.toUpperCase()}`]?.trim();
    const model = override || preset[role].model;
    if (!/^[^/\s]+\/[^/\s]+$/.test(model)) {
      return err(`MODEL_${role.toUpperCase()} must look like "provider/model", got "${model}"`, 400);
    }
    config[role] = { model, temperature: preset[role].temperature };
  }
  const writer = modelFamily(config.write.model);
  for (const role of ["solve", "judge"] as const) {
    if (modelFamily(config[role].model) === writer) {
      return err(
        `The ${role} model (${config[role].model}) must come from a different family than the writer (${config.write.model})`,
        400,
      );
    }
  }
  return ok(config);
}
