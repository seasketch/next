import { Request, Response } from "express";
import { normalizeAccessToken } from "../src/auth/normalizeAccessToken";
import authorizationMiddleware, {
  readBearerToken,
} from "../src/middleware/authorizationMiddleware";

function request(
  query: Record<string, unknown>,
  authorization?: string
): Request {
  return {
    method: "GET",
    headers: authorization ? { authorization } : {},
    query,
    header(name: string) {
      if (name.toLowerCase() === "authorization") {
        return authorization;
      }
      return undefined;
    },
  } as unknown as Request;
}

describe("normalizeAccessToken", () => {
  test("converts null, false, undefined, and whitespace to null", () => {
    expect(normalizeAccessToken(null)).toBeNull();
    expect(normalizeAccessToken(undefined)).toBeNull();
    expect(normalizeAccessToken(false)).toBeNull();
    for (const value of [
      "null",
      "NULL",
      " Null ",
      "false",
      "FALSE",
      " false ",
      "undefined",
      " Undefined ",
      "",
      " ",
      "\t",
      "\n",
      " \r\n ",
    ]) {
      expect(normalizeAccessToken(value)).toBeNull();
    }
  });

  test("keeps a real token and trims surrounding whitespace", () => {
    expect(normalizeAccessToken("eyJabc.def.ghi")).toBe("eyJabc.def.ghi");
    expect(normalizeAccessToken("  eyJabc.def.ghi\n")).toBe("eyJabc.def.ghi");
    expect(normalizeAccessToken("true")).toBe("true");
  });
});

describe("readBearerToken", () => {
  test("ignores an absent query token and uses a bearer header", () => {
    expect(readBearerToken(request({ token: "null" }))).toBeNull();
    expect(readBearerToken(request({ token: "false" }))).toBeNull();
    expect(readBearerToken(request({ token: " " }))).toBeNull();
    expect(
      readBearerToken(request({ token: "null" }, "Bearer eyJabc.def.ghi"))
    ).toBe("eyJabc.def.ghi");
    expect(readBearerToken(request({}, "Bearer null"))).toBeNull();
    expect(readBearerToken(request({}, "Bearer false"))).toBeNull();
    expect(readBearerToken(request({}, "Bearer   "))).toBeNull();
  });

  test("prefers a real query token over the header", () => {
    expect(
      readBearerToken(request({ token: "eyJfrom.query" }, "Bearer eyJheader"))
    ).toBe("eyJfrom.query");
  });

  test("treats a blank websocket token as anonymous", () => {
    const req = {
      normalizedConnectionParams: { authorization: "Bearer null" },
      query: { token: "eyJshould.not.win" },
      header: () => "Bearer eyJheader",
    } as unknown as Request;
    expect(readBearerToken(req)).toBeNull();
  });
});

describe("authorization middleware", () => {
  test("does not reject sketch downloads that send token=null", (done) => {
    delete process.env.E2E_TEST_MODE;
    const samples = ["null", "false", " ", "undefined", " NULL "];
    let remaining = samples.length;
    for (const token of samples) {
      authorizationMiddleware(
        request({ token }),
        {} as Response,
        (error?: unknown) => {
          expect(error).toBeUndefined();
          remaining -= 1;
          if (remaining === 0) {
            done();
          }
        }
      );
    }
  });
});
