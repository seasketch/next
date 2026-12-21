const ABSENT_ACCESS_TOKENS = new Set(["null", "false", "undefined"]);

/**
 * Access tokens placed on a query string or Authorization header.
 *
 * Logged-out clients stringify a missing value, so requests arrive as
 * `token=null`, `token=false`, `token=undefined`, or whitespace. Those are
 * not credentials. Return null so the request stays anonymous instead of
 * failing JWT verification with Unauthorized.
 */
export function normalizeAccessToken(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === "" || ABSENT_ACCESS_TOKENS.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
}
