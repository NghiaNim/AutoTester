import { describe, expect, it } from "vitest";
import { ingestMaterials } from "@/lib/pipeline";
import { MaterialSetSchema } from "@/lib/schemas";
import { FixtureServer, Route, startFixtureServer } from "../evals/lib/fixture-server";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

const idsIn = (text: string) => [...new Set(text.match(/\b[0-9a-f]{8}-\d+\b/g) ?? [])];
const words = Array(80).fill("magma").join(" ");
const routes = new Map<string, Route>([
  ["/pack-a/page.html", { status: 200, body: `<html><body><p>${words}</p></body></html>`, contentType: "text/html; charset=utf-8" }],
  ["/bad/gone", { status: 404, body: "gone", contentType: "text/plain" }],
]);

/** Ingests the pack's page through the given server and returns what the cache would key on. */
async function ingestOnce(server: FixtureServer) {
  try {
    const llm = fakeLlm({ topic_map: (request) => ({ units: [{ name: "Magma", topics: [{ name: "Magma", weight: 1, chunk_ids: idsIn(llm.textOf(request)) }] }] }) });
    const deps = fakeDeps(llm, { fetchImpl: server.fetch, allowPrivateHosts: true });
    const set = MaterialSetSchema.parse((await ingestMaterials([{ kind: "url", url: server.url("/pack-a/page.html") }], deps)).data);
    const bad = await ingestMaterials([{ kind: "url", url: server.url("/bad/gone") }], deps);
    return { set, bodies: llm.requests.map((r) => JSON.stringify({ system: r.system, user: r.user })), badError: bad.error, port: server.port };
  } finally {
    await server.close();
  }
}

describe("fixture server", () => {
  it("records the same URL whatever port it listens on, so cache keys do not change per run", async () => {
    // Both open at once, so they cannot share a port.
    const [a, b] = [await startFixtureServer(routes), await startFixtureServer(routes)];
    const first = await ingestOnce(a);
    const second = await ingestOnce(b);
    expect(first.port).not.toBe(second.port);
    expect(first.set.chunks.map((c) => c.id)).toEqual(second.set.chunks.map((c) => c.id));
    expect(first.set.chunks[0]!.source).toEqual({ kind: "url", url: "http://fixtures.local/pack-a/page.html" });
    expect(first.bodies.length).toBeGreaterThan(0);
    expect(first.bodies).toEqual(second.bodies);
    expect(first.bodies.join("\n")).not.toMatch(/127\.0\.0\.1|:\d{4,5}\//);
    expect(first.badError).toBe(second.badError);
    expect(first.badError).toMatch(/fixtures\.local\/bad\/gone.*404/);
  });

  it("only rewrites the fixture host", async () => {
    const server = await startFixtureServer(routes);
    try {
      const response = await server.fetch(server.url("/pack-a/page.html"));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("magma");
      expect((await server.fetch(server.url("/missing"))).status).toBe(404);
    } finally {
      await server.close();
    }
  });
});
