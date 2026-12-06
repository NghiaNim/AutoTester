/**
 * Whether a POST's Origin header shows it came from another site. A missing Origin passes (older browsers, server tools);
 * the caller has already refused `Sec-Fetch-Site: cross-site`. `Origin: null` (what Chrome sends on a same-origin form
 * post under a strict Referrer-Policy, but also what a sandboxed or data: page sends) passes only with
 * `Sec-Fetch-Site: same-origin`, which the browser sets and no page can forge.
 */
export function foreignOrigin(request: Request, host: string): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  if (origin === "null") return request.headers.get("sec-fetch-site") !== "same-origin";
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}
