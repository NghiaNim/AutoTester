import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessToken, allowed } from "@/lib/app/access";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "mts-tok-")); });
afterEach(() => rm(root, { recursive: true, force: true }));

describe("access", () => {
  it("creates the token once and keeps it", async () => {
    const t = await accessToken(root);
    expect(t).toMatch(/^[0-9a-f]{32,}$/);
    expect(await accessToken(root)).toBe(t);
  });
  it("a LAN request without the token is refused, with it allowed; localhost always allowed", async () => {
    const token = await accessToken(root);
    const lan = { host: "192.168.1.20:3000", remoteAddress: "192.168.1.55", cookie: undefined, query: {} as Record<string, string | undefined> };
    expect(allowed(lan)).toBe(false);
    expect(allowed({ ...lan, query: { t: "wrong" } })).toBe(false);
    expect(allowed({ ...lan, cookie: "study_token=wrong" })).toBe(false);
    expect(allowed({ ...lan, query: { t: token } })).toBe(true);
    expect(allowed({ ...lan, cookie: `a=b; study_token=${token}` })).toBe(true);
    for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(allowed({ ...lan, remoteAddress })).toBe(true);
    expect(allowed({ ...lan, remoteAddress: undefined })).toBe(false);
  });
});
