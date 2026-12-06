/**
 * Live check of the Azure AI Foundry preset: npm run azure:smoke -- --yes
 * One tiny structured call per distinct preset model (max 30 output tokens, capped at $0.01 in total). Costs real money,
 * so it refuses to run without --yes. Reads AZURE_FOUNDRY_KEY, AZURE_FOUNDRY_OPENAI_ENDPOINT, AZURE_PRICES and
 * MODEL_<ROLE> from the environment or .env.local, and never prints them. Exits 1 if a model failed
 * (a model whose quota is still initializing is reported as "not ready yet" and does not fail the run).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { runAzureSmoke } from "../lib/openrouter/azure-smoke";

async function main() {
  const envFile = path.join(process.cwd(), ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const result = await runAzureSmoke({ argv: process.argv.slice(2), env: process.env, log: (line) => console.log(line) });
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
