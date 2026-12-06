import { TOKEN_COOKIE, allowed } from "@/lib/app/access";

/** What the custom server knows about a request before Next sees it. `remoteAddress` is the socket's, never a header. */
export type GateRequest = { url: string | undefined; host: string | undefined; remoteAddress: string | undefined; cookie: string | undefined };
/** `redirect`: the same address without the token, sent with the cookie so the token leaves the address bar. */
export type GateResult = { allow: boolean; setCookie?: string; redirect?: string };
/** `lanHost`: this computer's address on the network (the one in the printed phone link), or null when offline. */
export type GateOptions = { lanHost: string | null };

/** Set by server.ts to the LAN address it prints, so the routes accept the same host names as the gate. */
export const LAN_HOST_ENV = "STUDY_APP_LAN_HOST";
/** Set by server.ts to the port it listens on, for the phone link on the submit page. */
export const PORT_ENV = "STUDY_APP_PORT";

const THIRTY_DAYS = 60 * 60 * 24 * 30;
const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True when the Host header names this computer: localhost, 127.0.0.1, [::1] or its LAN address, with any port.
 * Anything else is refused, so a web page whose name was re-pointed at this computer (DNS rebinding) cannot use the app.
 */
export function knownHost(host: string | undefined | null, lanHost: string | null): boolean {
  if (!host) return false;
  const name = (/^(\[[^\]]+\]|[^:]+)(:\d+)?$/.exec(host.trim().toLowerCase()) ?? [])[1];
  if (!name) return false;
  return LOCAL_NAMES.has(name) || (lanHost !== null && name === lanHost.toLowerCase());
}

/**
 * Lets a request through when it names a known host and comes from this computer or carries the access token
 * (link `?t=` or cookie). A valid token in the link sets the cookie and sends the browser to the same address without it.
 */
export function gate(req: GateRequest, opts: GateOptions): GateResult {
  if (!knownHost(req.host, opts.lanHost)) return { allow: false };
  let url: URL | null;
  try {
    url = new URL(req.url ?? "/", "http://local");
  } catch {
    url = null;
  }
  const t = url?.searchParams.get("t") ?? undefined;
  if (!allowed({ host: req.host, remoteAddress: req.remoteAddress, cookie: req.cookie, query: { t } })) return { allow: false };
  // Checked as if from another computer, so only a token that matches counts.
  const linkTokenValid = t !== undefined && allowed({ host: req.host, remoteAddress: undefined, cookie: undefined, query: { t } });
  if (!linkTokenValid || !url) return { allow: true };
  url.searchParams.delete("t");
  // One leading slash only: "//host" in Location would send the browser to another site.
  return { allow: true, setCookie: `${TOKEN_COOKIE}=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${THIRTY_DAYS}`, redirect: `/${url.pathname.replace(/^[/\\]+/, "")}${url.search}` };
}
