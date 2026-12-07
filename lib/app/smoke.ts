/** Pure checks for scripts/smoke-hosted.ts, which probes a deployed site without signing in or spending anything. */

/** The site address without a trailing slash; throws unless it starts with http:// or https://. */
export function normalizeBase(raw: string): string {
  const s = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(s)) throw new Error(`The site address must start with http:// or https://, got "${raw}".`);
  return s;
}

/** Where a Location header points, as a URL resolved against the site; null when absent or unparseable. */
function target(location: string | null, base: string): URL | null {
  if (!location) return null;
  try {
    return new URL(location, `${base}/`);
  } catch {
    return null;
  }
}

/** A 3xx answer whose Location is the site's own /login page. `base` defaults to a placeholder for relative Locations. */
export function sendsToLogin(status: number, location: string | null, base = "http://site.invalid"): boolean {
  if (status < 300 || status > 399) return false;
  const t = target(location, base);
  return !!t && t.origin === new URL(base).origin && (t.pathname === "/login" || t.pathname.startsWith("/login/"));
}

/** A redirect (or nothing) that stays on the site: never another host, never a protocol-relative `//host`. */
export function refusesOpenRedirect(status: number, location: string | null, base: string): boolean {
  if (status < 300 || status > 399) return false;
  if (location && (location.startsWith("//") || location.includes("\\"))) return false;
  const t = target(location, base);
  return !!t && t.origin === new URL(base).origin;
}

/** The security headers a response lacks (empty when all are present). */
export function missingSecurityHeaders(headers: Headers): string[] {
  const missing: string[] = [];
  if (headers.get("x-content-type-options")?.toLowerCase() !== "nosniff") missing.push("x-content-type-options: nosniff");
  if (!headers.get("referrer-policy")) missing.push("referrer-policy");
  // SAMEORIGIN, not DENY: the report page embeds the app's own report.html.
  if (headers.get("x-frame-options")?.toUpperCase() !== "SAMEORIGIN") missing.push("x-frame-options: SAMEORIGIN");
  if (!/frame-ancestors\s+'self'\s*(;|$)/i.test(headers.get("content-security-policy") ?? "")) missing.push("content-security-policy: frame-ancestors 'self'");
  return missing;
}

/** One route the smoke check calls without a session, and the status it must answer. */
export type SmokeRoute = { method: "GET" | "POST"; path: string; status: number };

/**
 * The API routes the smoke check probes signed out: the clock is public (200); creating a course, deleting data and a
 * job's status (with random ids, so it can only ever be a 401, never someone's job) need a session (401).
 */
export function smokeRoutes(randomId: () => string): SmokeRoute[] {
  return [
    { method: "POST", path: "/api/courses", status: 401 },
    { method: "GET", path: "/api/time", status: 200 },
    { method: "POST", path: "/api/account/delete", status: 401 },
    { method: "GET", path: `/api/c/${randomId()}/jobs/${randomId()}`, status: 401 },
  ];
}
