import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const TOKEN_COOKIE = "study_token";

let current: string | null = null;

/** The access token for phones on the LAN: made on first use, kept in `<root>/.cache/app-token`. Also the one `allowed` checks against. */
export async function accessToken(root: string): Promise<string> {
  const file = path.join(root, ".cache", "app-token");
  let token: string | null = null;
  try {
    const saved = (await readFile(file, "utf8")).trim();
    if (/^[0-9a-f]{32,}$/.test(saved)) token = saved;
  } catch {
    // no token yet
  }
  if (!token) {
    token = randomBytes(24).toString("hex");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, token + "\n", { mode: 0o600 });
  }
  current = token;
  return token;
}

const LOCAL = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function same(a: string | undefined, b: string): boolean {
  if (a === undefined || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function cookieValue(cookie: string | undefined): string | undefined {
  for (const part of (cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === TOKEN_COOKIE) return rest.join("=");
  }
  return undefined;
}

export type AccessRequest = { host: string | undefined; remoteAddress: string | undefined; cookie: string | undefined; query: { t?: string | undefined } };

/** Localhost always; any other address needs the token (from `accessToken`) in the query (`t`) or the cookie. */
export function allowed(req: AccessRequest): boolean {
  if (req.remoteAddress && LOCAL.has(req.remoteAddress)) return true;
  if (!current) return false;
  return same(req.query.t, current) || same(cookieValue(req.cookie), current);
}
