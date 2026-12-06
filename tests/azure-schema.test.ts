import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { azureJsonSchema, createAzureClient } from "@/lib/openrouter/azure";

const ROOT = path.resolve(__dirname, "..");

/** Every `schema: Name` handed to structured() in lib/ and evals/, resolved to the zod schema it names. */
async function responseSchemas(): Promise<{ schemas: { where: string; schema: z.ZodType }[]; sites: number }> {
  const files: string[] = [];
  for (const dir of ["lib", "evals"]) {
    for (const entry of await readdir(path.join(ROOT, dir), { recursive: true })) if (entry.endsWith(".ts")) files.push(path.join(dir, entry));
  }
  const out: { where: string; schema: z.ZodType }[] = [];
  let sites = 0;
  for (const file of files) {
    const src = await readFile(path.join(ROOT, file), "utf8");
    // Every structured() call names its schema; a call whose `schema:` the pattern below misses shows up as a mismatch.
    sites += [...src.matchAll(/^\s+schema_name: ["`]/gm)].length;
    for (const m of src.matchAll(/^\s+schema: ([A-Z]\w*),$/gm)) {
      const name = m[1]!;
      const own = (await import(path.join(ROOT, file))) as Record<string, unknown>;
      let schema = own[name];
      if (!schema) {
        const from = new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from "([^"]+)"`).exec(src)?.[1];
        if (from) schema = ((await import(from.startsWith("@/") ? path.join(ROOT, from.slice(2)) : path.resolve(ROOT, path.dirname(file), from))) as Record<string, unknown>)[name];
      }
      expect(schema, `${file}: export ${name} so this test can check it`).toBeInstanceOf(z.ZodType);
      out.push({ where: `${file}: ${name}`, schema: schema as z.ZodType });
    }
  }
  return { schemas: out, sites };
}

function typelessBranches(node: unknown, at = "$"): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => typelessBranches(n, `${at}[${i}]`));
  if (!node || typeof node !== "object") return [];
  const o = node as Record<string, unknown>;
  const here = Array.isArray(o.anyOf) ? (o.anyOf as Record<string, unknown>[]).flatMap((b, i) => ("type" in b ? [] : [`${at}.anyOf[${i}]`])) : [];
  return [...here, ...Object.entries(o).flatMap(([k, v]) => typelessBranches(v, `${at}.${k}`))];
}

describe("Azure response schemas", () => {
  it("every anyOf branch of every response schema the app sends carries a type", async () => {
    const { schemas, sites } = await responseSchemas();
    expect(schemas.length).toBe(sites);
    expect(sites).toBeGreaterThanOrEqual(21);
    const names = schemas.map((s) => s.where);
    expect(names.some((n) => n.endsWith("WrittenQuestionSchema"))).toBe(true);
    expect(names.some((n) => n.endsWith("OpenGradeSchema"))).toBe(true);
    for (const { where, schema } of schemas) expect(typelessBranches(azureJsonSchema(schema)), where).toEqual([]);
  }, 30_000);

  it("a nullable union becomes one flat anyOf, accepting the same values", () => {
    const S = z.object({ v: z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]).nullable(), k: z.literal("x").nullable(), e: z.enum(["p", "q"]).nullable() });
    const out = azureJsonSchema(S) as { properties: Record<string, { anyOf: Record<string, unknown>[] }> };
    expect(out.properties.v!.anyOf.map((b) => b.type)).toEqual(["object", "object", "null"]);
    expect(out.properties.k!.anyOf.map((b) => b.type)).toEqual(["string", "null"]);
    expect(out.properties.e!.anyOf.map((b) => b.type)).toEqual(["string", "null"]);
    expect(typelessBranches(out)).toEqual([]);
  });

  it("the Azure client sends the transformed schema", async () => {
    const S = z.object({ v: z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]).nullable() });
    let sent: { response_format: { json_schema: { schema: unknown } } } | null = null;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"v":null}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }) as typeof fetch;
    const client = createAzureClient({ apiKey: "k", endpoint: "https://x.openai.azure.com/openai/v1", fetchImpl, sleep: async () => {} });
    const result = await client.structured({ role: "write", model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0, system: "s", user: [{ type: "text", text: "u" }], schema: S, schema_name: "s", prompt_version: "v1" });
    expect(result.error).toBeNull();
    expect(sent!.response_format.json_schema.schema).toEqual(azureJsonSchema(S));
    expect(typelessBranches(sent!.response_format.json_schema.schema)).toEqual([]);
  });
});
