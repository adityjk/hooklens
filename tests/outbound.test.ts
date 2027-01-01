import { describe, expect, it } from "vitest";
import { cleanHeaders, parseHeaderLines } from "@/lib/outbound";

describe("cleanHeaders", () => {
  it("keeps ordinary names, lowercased and trimmed", () => {
    expect(cleanHeaders({ "X-Api-Key": "  abc123  ", Authorization: "Bearer t" })).toEqual({
      "x-api-key": "abc123",
      authorization: "Bearer t",
    });
  });

  it("drops what fetch would refuse or that smells like injection", () => {
    expect(
      cleanHeaders({
        host: "evil.test",
        "Content-Length": "99",
        "x-with space": "v",
        "x-empty": "   ",
        "x-newline": "a\r\nb",
        "x-nul": "a\u0000b",
        "x-number": 5,
        "x-ok": "v",
      }),
    ).toEqual({ "x-ok": "v" });
  });

  it("takes at most 20 headers and nothing at all from a non-object", () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`x-h${i}`, "v"]));
    expect(Object.keys(cleanHeaders(many))).toHaveLength(20);
    expect(cleanHeaders("X-A: b")).toEqual({});
    expect(cleanHeaders(null)).toEqual({});
  });
});

describe("parseHeaderLines", () => {
  it("reads one header per line and keeps colons inside the value", () => {
    expect(parseHeaderLines("X-Api-Key: abc\nAuthorization: Bearer a:b\n\nnonsense")).toEqual({
      "X-Api-Key": "abc",
      Authorization: "Bearer a:b",
    });
  });

  it("drops a line with no value", () => {
    expect(parseHeaderLines("X-A: ")).toEqual({});
  });
});
