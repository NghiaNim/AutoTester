import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessToken } from "@/lib/app/access";
import { gate } from "@/lib/app/gate";

let root: string;
let token: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mts-gate-"));
  delete (globalThis as Record<string, unknown>).__studyAppToken;
  token = await accessToken(root);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const lan = { url: "/c/algebra", host: "192.168.1.20:3000", remoteAddress: "192.168.1.55", cookie: undefined as string | undefined };

describe("the request gate in front of the app", () => {
  it("a LAN request without the token is refused", () => {
    expect(gate(lan)).toEqual({ allow: false });
    expect(gate({ ...lan, url: "/c/algebra?t=wrong" })).toEqual({ allow: false });
    expect(gate({ ...lan, cookie: "study_token=wrong" })).toEqual({ allow: false });
  });

  it("a spoofed Host header does not make a LAN request local", () => {
    expect(gate({ ...lan, host: "localhost:3000" }).allow).toBe(false);
    expect(gate({ ...lan, host: "127.0.0.1" }).allow).toBe(false);
  });

  it("a LAN request with the token in the link is allowed and gets the cookie", () => {
    const res = gate({ ...lan, url: `/c/algebra?x=1&t=${token}` });
    expect(res.allow).toBe(true);
    expect(res.setCookie).toBe(`study_token=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
  });

  it("a LAN request with the cookie is allowed and is not sent a new cookie", () => {
    expect(gate({ ...lan, cookie: `theme=dark; study_token=${token}` })).toEqual({ allow: true });
  });

  it("localhost is allowed without a token; a wrong token in its link sets no cookie", () => {
    for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      expect(gate({ ...lan, remoteAddress })).toEqual({ allow: true });
      expect(gate({ ...lan, remoteAddress, url: "/?t=wrong" })).toEqual({ allow: true });
    }
  });

  it("a request with no address or no url is refused unless it carries the token", () => {
    expect(gate({ url: undefined, host: undefined, remoteAddress: undefined, cookie: undefined })).toEqual({ allow: false });
    expect(gate({ url: undefined, host: undefined, remoteAddress: undefined, cookie: `study_token=${token}` })).toEqual({ allow: true });
  });
});
