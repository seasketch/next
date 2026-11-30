import { Request, Response } from "express";
import { isApiKeyToken, VerifiedApiKey } from "../apiKeys";
import authorizationMiddleware from "../middleware/authorizationMiddleware";
import { IncomingRequest } from "../middleware/IncomingRequest";
import userAccountMiddleware from "../middleware/userAccountMiddleware";
import { CatalogAuth, CatalogUser } from "./types";

export type VerifyApiKey = (token: string) => Promise<false | VerifiedApiKey>;

export function extractQueryApiKey(req: Request): {
  present: boolean;
  value: string | null;
} {
  if (!Object.prototype.hasOwnProperty.call(req.query, "api_key")) {
    return { present: false, value: null };
  }
  const raw = req.query.api_key;
  if (typeof raw !== "string") {
    return { present: true, value: null };
  }
  const trimmed = raw.trim();
  return { present: true, value: trimmed.length > 0 ? trimmed : null };
}

export function extractBearerToken(req: Request): string | null {
  const header = req.header("authorization");
  if (!header || !/^Bearer\s+/i.test(header)) {
    return null;
  }
  const token = header.replace(/^Bearer\s+/i, "").trim();
  return token.length > 0 ? token : null;
}

/**
 * Authenticates a layer catalog request against either a project API key
 * (`?api_key=` or `Authorization: Bearer <api-key>`) or a user access token
 * (`Authorization: Bearer <access-token>`).
 *
 * An explicit `?api_key=` parameter always authenticates as an API key and
 * never falls back to a user token or anonymous access.
 */
export function createCatalogAuthenticator(options: {
  verifyApiKey: VerifyApiKey;
  authenticateUser?: (
    req: IncomingRequest,
    res: Response
  ) => Promise<CatalogUser | null>;
}): (req: IncomingRequest, res: Response) => Promise<CatalogAuth | null> {
  const authenticateUser = options.authenticateUser ?? authenticateRequest;

  return async function authenticateCatalogRequest(
    req: IncomingRequest,
    res: Response
  ): Promise<CatalogAuth | null> {
    const queryKey = extractQueryApiKey(req);
    if (queryKey.present) {
      if (!queryKey.value) {
        return { kind: "invalid" };
      }
      const claims = await options.verifyApiKey(queryKey.value);
      if (!claims) {
        return { kind: "invalid" };
      }
      return { kind: "apiKey", ...claims };
    }

    const bearer = extractBearerToken(req);
    if (bearer && isApiKeyToken(bearer)) {
      const claims = await options.verifyApiKey(bearer);
      if (!claims) {
        return { kind: "invalid" };
      }
      return { kind: "apiKey", ...claims };
    }

    return authenticateUser(req, res);
  };
}

/**
 * Reads the caller's user access token the same way the GraphQL API does.
 * A missing or invalid token is an anonymous caller.
 */
export function authenticateRequest(
  req: IncomingRequest,
  res: Response
): Promise<CatalogUser | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (user: CatalogUser | null) => {
      if (!settled) {
        settled = true;
        resolve(user);
      }
    };
    const fail = (error: unknown) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
    try {
      authorizationMiddleware(req, res, (error?: unknown) => {
        if (error) {
          const code = (error as { code?: string }).code;
          if (code === "invalid_token") {
            finish(null);
            return;
          }
          fail(error);
          return;
        }
        userAccountMiddleware(req, res, (accountError?: unknown) => {
          if (accountError) {
            fail(accountError);
            return;
          }
          if (!req.user?.id) {
            finish(null);
            return;
          }
          finish({
            kind: "user",
            id: req.user.id,
            superuser: !!req.user.superuser,
            emailVerified: !!req.user.emailVerified,
          });
        });
      });
    } catch (error) {
      fail(error);
    }
  });
}
