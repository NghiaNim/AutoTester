import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const TOKEN_COOKIE = "study_token";

// One token per process, shared by every route bundle the framework loads.
const SLOT = "__studyAppToken";
const slot = globalThis as unknown as Record<string, string | undefined>;
const TOKEN_FORM = /^[0-9a-f]{32,}$/;

/** The access token for phones on the LAN: made on first use, kept in `<root>/.cache/app-token`. Also the one `allowed` checks against. */
export async function accessToken(root: string): Promise<string> {
  const file = path.join(root, ".cache", "app-token");
  const saved = async () => {
    try {
      const t = (await readFile(file, "utf8")).trim();
      return TOKEN_FORM.test(t) ? t : null;
    } catch {
      return null;
    }
  };
  let token = await saved();
  if (!token) {
    const fresh = randomBytes(24).toString("hex");
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, fresh + "\n", { mode: 0o600 });
    // Exclusive create: of several first callers one wins and the rest read its token.
    await link(tmp, file).catch((e: NodeJS.ErrnoException) => { if (e.code !== "EEXIST") throw e; });
    await unlink(tmp).catch(() => undefined);
    token = (await saved()) ?? fresh;
  }
  slot[SLOT] = token;
  return token;
}

function currentToken(): string | null {
  if (slot[SLOT]) return slot[SLOT]!;
  try {
    const t = readFileSync(path.join(process.cwd(), ".cache", "app-token"), "utf8").trim();
    if (TOKEN_FORM.test(t)) return (slot[SLOT] = t);
  } catch {
    // no token yet
  }
  return null;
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
  const token = currentToken();
  if (!token) return false;
  return same(req.query.t, token) || same(cookieValue(req.cookie), token);
}

/** Set by the server on every request it passes on: "local" when the socket is this computer's, else "lan". */
export const VIEWER_HEADER = "x-study-viewer";

/**
 * Marks who is asking, from the socket address (never from what the request says): any incoming copy of the header is
 * replaced, so a phone on the network cannot claim to be this computer. Pages use it to keep the access token off a phone's screen.
 */
export function stampViewer(headers: Record<string, string | string[] | undefined>, remoteAddress: string | undefined): void {
  for (const name of Object.keys(headers)) if (name.toLowerCase() === VIEWER_HEADER) delete headers[name];
  headers[VIEWER_HEADER] = remoteAddress && LOCAL.has(remoteAddress) ? "local" : "lan";
}
