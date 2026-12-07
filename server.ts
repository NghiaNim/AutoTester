/**
 * The study app: `npm run app`. Serves the course screens on this computer and the local network.
 * Local mode only: the hosted app (STUDY_MODE=hosted) runs on plain `next start` / Vercel with sign-in instead of this gate (docs/hosting.md).
 *
 * Every request passes the gate first. It must name this computer (localhost or the printed LAN address), so a web page
 * re-pointed here by DNS cannot use the app. Then, by the socket's own address (headers can be forged on the network):
 * this computer always gets in; another device needs the access token from the printed link or its cookie.
 */
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { networkInterfaces } from "node:os";
import { loadEnvConfig } from "@next/env";
import next from "next";
import { accessToken, stampViewer } from "@/lib/app/access";
import { LAN_HOST_ENV, PORT_ENV, gate } from "@/lib/app/gate";
import type { GateRequest } from "@/lib/app/gate";

const REFUSED = "Open the link or QR code shown on the computer running the app.\n";

/** The first IPv4 address other devices on the network can reach, or null when offline. */
function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return null;
}

const gateFor = (req: { url?: string; headers: { host?: string; cookie?: string }; socket: { remoteAddress?: string } }): GateRequest => ({
  url: req.url,
  host: req.headers.host,
  remoteAddress: req.socket.remoteAddress,
  cookie: req.headers.cookie,
});

async function main(): Promise<void> {
  const dir = process.cwd();
  const dev = process.env.NODE_ENV !== "production";
  loadEnvConfig(dir, dev);
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
  const token = await accessToken(dir);
  const lan = lanAddress();
  // The routes check the Host header against the same names as the gate.
  process.env[PORT_ENV] = String(port);
  if (lan) process.env[LAN_HOST_ENV] = lan;
  else delete process.env[LAN_HOST_ENV];
  const gateOptions = { lanHost: lan };

  // Next adds its websocket (live reload) listener to `httpServer`; giving it this emitter keeps those upgrades behind the gate too.
  const upgrades = new EventEmitter();
  const app = next({ dev, dir, port, hostname: lan ?? "localhost", httpServer: upgrades as unknown as Server });
  const handle = app.getRequestHandler();
  await app.prepare();

  const server = createServer((req, res) => {
    const verdict = gate(gateFor(req), gateOptions);
    // The address may carry the token; never pass it on to another site. same-origin (not no-referrer) so a same-origin
    // form post carries a real Origin header instead of `Origin: null`.
    res.setHeader("Referrer-Policy", "same-origin");
    // Only the app's own pages may frame it (the report page embeds report.html).
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
    if (!verdict.allow) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end(REFUSED);
      return;
    }
    if (verdict.setCookie && verdict.redirect) {
      // Cookie set; load the same page again without the token in the address bar.
      res.writeHead(302, { "Set-Cookie": verdict.setCookie, Location: verdict.redirect, "cache-control": "no-store" });
      res.end();
      return;
    }
    // Pages learn whether the viewer is this computer from the socket, never from the request (the submit page's QR carries the token).
    stampViewer(req.headers, req.socket.remoteAddress);
    void handle(req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    if (!gate(gateFor(req), gateOptions).allow) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    upgrades.emit("upgrade", req, socket, head);
  });
  server.listen(port, "0.0.0.0", () => {
    console.log("Study app ready.");
    console.log(`  On this computer: http://localhost:${port}`);
    if (lan) {
      console.log(`  On a phone or tablet on the same network: http://${lan}:${port}/?t=${token}`);
      console.log("  Or open a mock's Submit pages screen on this computer and scan its QR code with the phone.");
    } else console.log("  No network address found, so only this computer can open the app.");
  });

  const stop = () => {
    server.close();
    void app.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch((e: unknown) => {
  console.error(`The app could not start: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
