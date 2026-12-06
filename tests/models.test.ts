import { describe, expect, it } from "vitest";
import { AZURE_MODELS, MODEL_ROLES, PROVISIONAL_MODELS, loadModelConfig, modelFamily, resolveProvider } from "@/lib/config/models";

describe("model config", () => {
  it("has one model per role by default, with solver and judge outside the writer's family", () => {
    const config = loadModelConfig({});
    expect(config.error).toBeNull();
    for (const role of MODEL_ROLES) expect(config.data![role].model).toMatch(/.+\/.+/);
    expect(modelFamily(config.data!.solve.model)).not.toBe(modelFamily(config.data!.write.model));
    expect(modelFamily(config.data!.judge.model)).not.toBe(modelFamily(config.data!.write.model));
  });
  it("lets each role be overridden from the environment", () => {
    const config = loadModelConfig({ MODEL_READ: "openai/some-vision-model" });
    expect(config.data!.read.model).toBe("openai/some-vision-model");
  });
  it("refuses a solver or judge from the writer's family", () => {
    expect(loadModelConfig({ MODEL_WRITE: "openai/a", MODEL_SOLVE: "openai/b", MODEL_JUDGE: "google/c" }).error).toMatch(/solve/);
    expect(loadModelConfig({ MODEL_WRITE: "google/a", MODEL_SOLVE: "openai/b", MODEL_JUDGE: "google/c" }).error).toMatch(/judge/);
  });
  it("refuses a malformed model ID", () => {
    expect(loadModelConfig({ MODEL_GRADE: "just-a-name" }).error).toMatch(/MODEL_GRADE/);
  });
  it("grades at a low temperature", () => {
    expect(loadModelConfig({}).data!.grade.temperature).toBeLessThanOrEqual(0.2);
  });
});

describe("model provider", () => {
  it("defaults to Azure when AZURE_FOUNDRY_KEY is set, else OpenRouter", () => {
    expect(resolveProvider({}).data).toBe("openrouter");
    expect(resolveProvider({ OPENROUTER_KEY: "k" }).data).toBe("openrouter");
    expect(resolveProvider({ AZURE_FOUNDRY_KEY: "k" }).data).toBe("azure");
    expect(resolveProvider({ AZURE_FOUNDRY_KEY: "  " }).data).toBe("openrouter");
  });
  it("follows LLM_PROVIDER when it is set", () => {
    expect(resolveProvider({ AZURE_FOUNDRY_KEY: "k", LLM_PROVIDER: "openrouter" }).data).toBe("openrouter");
    expect(resolveProvider({ LLM_PROVIDER: "Azure" }).data).toBe("azure");
    expect(resolveProvider({ LLM_PROVIDER: "bedrock" }).error).toMatch(/LLM_PROVIDER/);
  });
  it("uses the OpenRouter models for OpenRouter", () => {
    const config = loadModelConfig({ OPENROUTER_KEY: "k" });
    for (const role of MODEL_ROLES) expect(config.data![role].model).toBe(PROVISIONAL_MODELS[role].model);
  });
  it("uses DeepSeek for every role on Azure (owner, 2026-12-06)", () => {
    const config = loadModelConfig({ AZURE_FOUNDRY_KEY: "k" });
    expect(config.error).toBeNull();
    for (const role of MODEL_ROLES) expect(config.data![role].model).toBe("deepseek/DeepSeek-V4.1-Flash");
    expect(modelFamily(config.data!.solve.model)).toBe(modelFamily(config.data!.write.model));
  });
  it("enforces the different-family rule on Azure when ALLOW_SAME_FAMILY=0", () => {
    expect(loadModelConfig({ AZURE_FOUNDRY_KEY: "k", ALLOW_SAME_FAMILY: "0" }).error).toMatch(/different family/);
  });
  it("still enforces the different-family rule on OpenRouter unless ALLOW_SAME_FAMILY=1", () => {
    const env = { OPENROUTER_KEY: "k", MODEL_SOLVE: "anthropic/claude-x" };
    expect(loadModelConfig(env).error).toMatch(/different family/);
    expect(loadModelConfig({ ...env, ALLOW_SAME_FAMILY: "1" }).error).toBeNull();
  });
  it("still takes MODEL_<ROLE> overrides on Azure", () => {
    expect(loadModelConfig({ AZURE_FOUNDRY_KEY: "k", MODEL_GRADE: "openai/gpt-4.1-mini" }).data!.grade.model).toBe("openai/gpt-4.1-mini");
  });
  it("refuses an unknown LLM_PROVIDER", () => {
    expect(loadModelConfig({ LLM_PROVIDER: "x" }).error).toMatch(/LLM_PROVIDER/);
  });
});
