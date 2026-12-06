/**
 * Free checks against a deployed site: npm run smoke -- https://your-site.example.com
 * No sign-in, no model calls, nothing written. Exits 1 if any check fails.
 */
import { missingSecurityHeaders, normalizeBase, refusesOpenRedirect, sendsToLogin } from "../lib/app/smoke";

const API_ROUTES: Array<[string, string]> = [
  ["GET", "/api/courses"],
  ["POST", "/api/courses"],
  ["GET", "/api/time"],
  ["POST", "/api/account/delete"],
];

async function hit(base: string, method: string, path: string) {
  return fetch(`${base}${path}`, { method, redirect: "manual", body: method === "POST" ? "{}" : undefined, headers: method === "POST" ? { "content-type": "application/json" } : {} });
}

async function main() {
  const arg = process.argv[2] ?? process.env.SMOKE_URL;
  if (!arg) throw new Error("Usage: npm run smoke -- https://your-site.example.com");
  const base = normalizeBase(arg);
  let failed = 0;
  const report = (ok: boolean, name: string, detail = "") => {
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : detail ? `  (${detail})` : ""}`);
  };

  const home = await hit(base, "GET", "/");
  report(sendsToLogin(home.status, home.headers.get("location"), base), "home redirects to /login when signed out", `status ${home.status}, location ${home.headers.get("location")}`);
  const missing = missingSecurityHeaders(home.headers);
  report(missing.length === 0, "security headers on the home page", `missing ${missing.join(", ")}`);

  const login = await hit(base, "GET", "/login");
  report(login.status === 200, "login page opens", `status ${login.status}`);

  for (const [method, path] of API_ROUTES) {
    const res = await hit(base, method, path);
    report(res.status === 401, `${method} ${path} answers 401 without a session`, `status ${res.status}`);
  }

  for (const next of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
    const res = await hit(base, "GET", `/auth/callback?next=${encodeURIComponent(next)}`);
    report(refusesOpenRedirect(res.status, res.headers.get("location"), base), `/auth/callback ignores next=${next}`, `status ${res.status}, location ${res.headers.get("location")}`);
  }

  console.log(failed ? `\n${failed} check(s) failed.` : "\nAll free checks passed. Now click through the checklist in docs/hosting.md.");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
