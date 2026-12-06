import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type Route = { status: number; body: string | Uint8Array; contentType: string };

/** The fixed origin evals record for served fixtures (chunk ids, source tags, prompts, error text). */
export const FIXTURE_ORIGIN = "http://fixtures.local";

export type FixtureServer = {
  /** The stable address of a served path; it never names the port, so cache keys stay the same across runs. */
  url(path: string): string;
  /** A fetch that sends requests for FIXTURE_ORIGIN to this server's random localhost port; pass it as deps.fetchImpl. */
  fetch: typeof fetch;
  port: number;
  close(): Promise<void>;
};

/** Serves saved web snapshots and deliberately broken pages over real HTTP on localhost. */
export async function startFixtureServer(routes: Map<string, Route>): Promise<FixtureServer> {
  const server = createServer((req, res) => {
    const route = routes.get((req.url ?? "/").split("?")[0]!);
    if (!route) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    res.writeHead(route.status, { "Content-Type": route.contentType }).end(route.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const live = `http://127.0.0.1:${port}`;
  const rewrite: typeof fetch = (input, init) => {
    const href = input instanceof Request ? input.url : String(input);
    if (!href.startsWith(`${FIXTURE_ORIGIN}/`)) return fetch(input, init);
    return fetch(live + href.slice(FIXTURE_ORIGIN.length), init);
  };
  return {
    url: (path) => `${FIXTURE_ORIGIN}${path}`,
    fetch: rewrite,
    port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
