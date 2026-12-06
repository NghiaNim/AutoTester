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

const LAN_IP = "192.168.1.20";
const lan = { url: "/c/algebra", host: "192.168.1.20:3000", remoteAddress: "192.168.1.55", cookie: undefined as string | undefined };
const g = (req: Parameters<typeof gate>[0]) => gate(req, { lanHost: LAN_IP });

describe("the request gate in front of the app", () => {
  it("a LAN request without the token is refused", () => {
    expect(g(lan)).toEqual({ allow: false });
    expect(g({ ...lan, url: "/c/algebra?t=wrong" })).toEqual({ allow: false });
    expect(g({ ...lan, cookie: "study_token=wrong" })).toEqual({ allow: false });
  });

  it("a spoofed Host header does not make a LAN request local", () => {
    expect(g({ ...lan, host: "localhost:3000" }).allow).toBe(false);
    expect(g({ ...lan, host: "127.0.0.1" }).allow).toBe(false);
  });

  it("a LAN request with the token in the link is allowed and gets the cookie", () => {
    const res = g({ ...lan, url: `/c/algebra?x=1&t=${token}` });
    expect(res.allow).toBe(true);
    expect(res.setCookie).toBe(`study_token=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
    // the token leaves the address bar: the same page again, without t
    expect(res.redirect).toBe("/c/algebra?x=1");
    expect(g({ ...lan, url: `/?t=${token}` }).redirect).toBe("/");
    // never a redirect to another site
    for (const url of [`/.//evil.com?t=${token}`, `//evil.com/?t=${token}`, `/\\evil.com?t=${token}`]) expect(g({ ...lan, url }).redirect, url).toMatch(/^\/(?!\/)/);
  });

  it("a LAN request with the cookie is allowed and is not sent a new cookie", () => {
    expect(g({ ...lan, cookie: `theme=dark; study_token=${token}` })).toEqual({ allow: true });
  });

  it("localhost is allowed without a token; a wrong token in its link sets no cookie", () => {
    for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      expect(g({ ...lan, remoteAddress })).toEqual({ allow: true });
      expect(g({ ...lan, remoteAddress, url: "/?t=wrong" })).toEqual({ allow: true });
    }
  });

  it("a request with no address or no url is refused unless it carries the token", () => {
    expect(g({ url: undefined, host: "localhost:3000", remoteAddress: undefined, cookie: undefined })).toEqual({ allow: false });
    expect(g({ url: undefined, host: "localhost:3000", remoteAddress: undefined, cookie: `study_token=${token}` })).toEqual({ allow: true });
  });

  it("a page on another host name rebound to this computer is refused (DNS rebinding), even with the token", () => {
    for (const host of ["evil.com:3000", "evil.com", "localhost.evil.com:3000", "127.0.0.1.nip.io:3000", "192.168.1.21:3000", "", undefined]) {
      expect(g({ ...lan, host, remoteAddress: "127.0.0.1" }), String(host)).toEqual({ allow: false });
      expect(g({ ...lan, host, cookie: `study_token=${token}` }), String(host)).toEqual({ allow: false });
    }
  });

  it("the known host names reach the app: localhost, 127.0.0.1, [::1] and the LAN address", () => {
    for (const host of ["localhost:3000", "localhost", "LOCALHOST:3000", "127.0.0.1:3000", "[::1]:3000"]) expect(g({ ...lan, host, remoteAddress: "127.0.0.1" }), host).toEqual({ allow: true });
    expect(g({ ...lan, host: "192.168.1.20:3000", cookie: `study_token=${token}` })).toEqual({ allow: true });
    expect(gate({ ...lan, host: "192.168.1.20:3000", remoteAddress: "127.0.0.1" }, { lanHost: null })).toEqual({ allow: false });
  });
});
