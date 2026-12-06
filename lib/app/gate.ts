import { TOKEN_COOKIE, allowed } from "@/lib/app/access";

/** What the custom server knows about a request before Next sees it. `remoteAddress` is the socket's, never a header. */
export type GateRequest = { url: string | undefined; host: string | undefined; remoteAddress: string | undefined; cookie: string | undefined };
export type GateResult = { allow: boolean; setCookie?: string };

const THIRTY_DAYS = 60 * 60 * 24 * 30;

/**
 * Lets a request through when it comes from this computer or carries the access token (link `?t=` or cookie).
 * A valid token in the link also sets the cookie, so the phone keeps access after the link is gone.
 */
export function gate(req: GateRequest): GateResult {
  let t: string | undefined;
  try {
    t = new URL(req.url ?? "/", "http://local").searchParams.get("t") ?? undefined;
  } catch {
    t = undefined;
  }
  if (!allowed({ host: req.host, remoteAddress: req.remoteAddress, cookie: req.cookie, query: { t } })) return { allow: false };
  // Checked as if from another computer, so only a token that matches counts.
  const linkTokenValid = t !== undefined && allowed({ host: req.host, remoteAddress: undefined, cookie: undefined, query: { t } });
  if (!linkTokenValid) return { allow: true };
  return { allow: true, setCookie: `${TOKEN_COOKIE}=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${THIRTY_DAYS}` };
}
