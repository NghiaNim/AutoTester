import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Result, err, ok } from "@/lib/utils/result";

export type FetchPageOptions = {
  fetchImpl?: typeof fetch;
  /** Evals serve saved snapshots from localhost. The app leaves this off. */
  allowPrivateHosts?: boolean;
  /** Resolves a host name to its addresses. Defaults to the system resolver; tests pass a fake. */
  resolveHost?: (host: string) => Promise<string[]>;
};

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;
const READABLE_TYPES = /^(text\/html|application\/xhtml\+xml|text\/plain)\b/i;

const systemResolve = async (host: string) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

function isPrivateV4(address: string): boolean {
  const [a, b] = address.split(".").map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Loopback, private, link-local and unspecified addresses, in IPv4 or IPv6 (including IPv4-mapped IPv6). */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPrivateV4(address);
  if (version !== 6) return false;
  const lower = address.toLowerCase();
  const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPrivateV4(mapped[1]!);
  // The URL parser writes IPv4-mapped addresses in hex: [::ffff:127.0.0.1] becomes [::ffff:7f00:1].
  const mappedHex = /^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (mappedHex) {
    const [hi, lo] = [Number.parseInt(mappedHex[1]!, 16), Number.parseInt(mappedHex[2]!, 16)];
    return isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (lower === "::" || lower === "::1") return true;
  return /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
}

async function checkHost(url: URL, opts: FetchPageOptions): Promise<Result<true>> {
  if (opts.allowPrivateHosts) return ok(true);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const refuse = () => err<true>(`Refused to fetch ${url.href}: it points to a private or local network address`, 403);
  if (host === "localhost" || host.endsWith(".localhost")) return refuse();
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = await (opts.resolveHost ?? systemResolve)(host);
    } catch {
      return err(`Could not find the site ${host} (the name does not resolve)`, 502);
    }
  }
  if (addresses.length === 0) return err(`Could not find the site ${host} (the name does not resolve)`, 502);
  if (addresses.some(isPrivateAddress)) return refuse();
  return ok(true);
}

/**
 * Fetches a web page for ingestion. Refuses private and local addresses (checked on every redirect hop),
 * reports a failed status with its code, and refuses content that is not a web page.
 */
export async function fetchPage(url: string, opts: FetchPageOptions): Promise<Result<{ html: string; finalUrl: string }>> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    return err(`"${url}" is not a valid web address`, 400);
  }
  const fetchImpl = opts.fetchImpl ?? fetch;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      return err(`Refused to fetch ${current.href}: only http and https links are supported`, 400);
    }
    const allowed = await checkHost(current, opts);
    if (allowed.error !== null) return allowed;

    let response: Response;
    try {
      response = await fetchImpl(current.href, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "user-agent": "MockTestStudio/0.1 (study materials reader)", accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
      });
    } catch (e) {
      return err(`Could not load ${current.href}: ${e instanceof Error ? e.message : String(e)}`, 502);
    }

    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      try {
        current = new URL(location, current);
      } catch {
        return err(`${current.href} redirected to an invalid address`, 502);
      }
      continue;
    }
    if (!response.ok) return err(`${current.href} returned HTTP ${response.status}; the page could not be read`, 502);

    const type = response.headers.get("content-type") ?? "";
    if (type && !READABLE_TYPES.test(type.trim())) {
      return err(`${current.href} is not a web page (content type ${type.split(";")[0]!.trim()}); only readable pages are supported`, 415);
    }
    return ok({ html: await response.text(), finalUrl: current.href });
  }
  return err(`${url} redirected more than ${MAX_REDIRECTS} times`, 502);
}
