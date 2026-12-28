export const PASSWORD_AUTH_PROVIDER = "auth0";

const PROVIDER_LABELS: { [provider: string]: string } = {
  "google-oauth2": "google",
  github: "github",
  facebook: "facebook",
  apple: "apple",
  windowslive: "microsoft",
  waad: "microsoft",
  twitter: "twitter",
  linkedin: "linkedin",
  auth0: "email",
};

export function isPasswordAuthProvider(
  authProvider?: string | null
): boolean {
  return !authProvider || authProvider === PASSWORD_AUTH_PROVIDER;
}

export function isOauthAuthProvider(authProvider?: string | null): boolean {
  return Boolean(authProvider) && authProvider !== PASSWORD_AUTH_PROVIDER;
}

export function authProviderLabel(authProvider?: string | null): string {
  if (!authProvider) {
    return PROVIDER_LABELS.auth0;
  }
  if (PROVIDER_LABELS[authProvider]) {
    return PROVIDER_LABELS[authProvider];
  }
  return authProvider.toLowerCase();
}
