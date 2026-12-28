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

export function displayedParticipantName(user: {
  canonicalEmail?: string | null;
  profile?: {
    fullname?: string | null;
    email?: string | null;
  } | null;
}): string {
  return (
    user.profile?.fullname ||
    user.profile?.email ||
    user.canonicalEmail ||
    ""
  );
}

export function duplicateDisplayedNames(
  users: Array<{
    canonicalEmail?: string | null;
    profile?: {
      fullname?: string | null;
      email?: string | null;
    } | null;
  }>
): Set<string> {
  const counts = new Map<string, number>();
  for (const user of users) {
    const name = displayedParticipantName(user);
    if (!name) {
      continue;
    }
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const duplicates = new Set<string>();
  counts.forEach((count, name) => {
    if (count > 1) {
      duplicates.add(name);
    }
  });
  return duplicates;
}
