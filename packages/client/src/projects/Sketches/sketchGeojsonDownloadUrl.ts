const ABSENT_ACCESS_TOKENS = new Set(["null", "false", "undefined"]);

/**
 * Same absent-token rule as `normalizeAccessToken` on the API.
 * A missing login is stringified into `?token=null`, which the API then
 * rejects as Unauthorized.
 */
export function normalizeUrlAccessToken(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === "" || ABSENT_ACCESS_TOKENS.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
}

export function sketchGeojsonDownloadUrl(
  baseServerEndpoint: string,
  sketchId: string,
  token: unknown
): string {
  // eslint-disable-next-line i18next/no-literal-string
  const base = `${baseServerEndpoint}/sketches/${sketchId}.geojson.json`;
  const accessToken = normalizeUrlAccessToken(token);
  if (!accessToken) {
    return base;
  }
  // eslint-disable-next-line i18next/no-literal-string
  return `${base}?token=${encodeURIComponent(accessToken)}`;
}
