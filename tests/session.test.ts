import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { proxy } from "@/proxy";
import { SESSION_COOKIE, SESSION_TTL_MS, sessionValid, sessionValue } from "@/lib/session";

const PASSWORD = "correct horse battery";
const setPassword = () => {
  process.env.ADMIN_PASSWORD = PASSWORD;
};

afterEach(() => {
  delete process.env.ADMIN_PASSWORD;
});

describe("session cookie", () => {
  it("accepts what it signed", async () => {
    setPassword();
    expect(await sessionValid(await sessionValue(PASSWORD))).toBe(true);
  });

  it("rejects an expired cookie even though the signature is genuine", async () => {
    setPassword();
    const expired = await sessionValue(PASSWORD, Date.now() - SESSION_TTL_MS - 1000);
    expect(await sessionValid(expired)).toBe(false);
  });

  it("rejects a foreign signature and an edited expiry", async () => {
    setPassword();
    expect(await sessionValid(await sessionValue("some other password"))).toBe(false);

    const [expires, sig] = (await sessionValue(PASSWORD)).split(".");
    expect(await sessionValid(`${Number(expires) + 60_000}.${sig}`)).toBe(false);
    expect(await sessionValid(`${expires}.${"0".repeat(64)}`)).toBe(false);
  });

  it("rejects missing and malformed values", async () => {
    setPassword();
    for (const value of [undefined, "", "garbage", `${Date.now() + 1000}.zz`]) {
      expect(await sessionValid(value)).toBe(false);
    }
  });

  it("lets everything through when no password is configured", async () => {
    expect(await sessionValid(undefined)).toBe(true);
    expect(await sessionValid("anything")).toBe(true);
  });
});

describe("proxy guard", () => {
  const request = (path: string, cookie?: string) =>
    new NextRequest(`http://localhost${path}`, {
      headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
    });

  it("401s a management API route without a session", async () => {
    setPassword();
    const res = await proxy(request("/api/endpoints"));
    expect(res.status).toBe(401);
  });

  it("redirects a page to the login screen", async () => {
    setPassword();
    const res = await proxy(request("/"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost/login");
  });

  it("passes with a valid cookie", async () => {
    setPassword();
    const res = await proxy(request("/api/endpoints", await sessionValue(PASSWORD)));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});
