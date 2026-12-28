import {
  authProviderLabel,
  displayedParticipantName,
  duplicateDisplayedNames,
  isOauthAuthProvider,
  isPasswordAuthProvider,
} from "./accountIdentity";

test("password accounts are auth0 or missing provider", () => {
  expect(isPasswordAuthProvider("auth0")).toBe(true);
  expect(isPasswordAuthProvider(null)).toBe(true);
  expect(isPasswordAuthProvider("google-oauth2")).toBe(false);
  expect(isOauthAuthProvider("google-oauth2")).toBe(true);
  expect(isOauthAuthProvider("auth0")).toBe(false);
});

test("provider labels stay lowercase for known oauth connections", () => {
  expect(authProviderLabel("google-oauth2")).toBe("google");
  expect(authProviderLabel("github")).toBe("github");
  expect(authProviderLabel("auth0")).toBe("email");
  expect(authProviderLabel("custom-saml")).toBe("custom-saml");
  expect(authProviderLabel("Custom-SAML")).toBe("custom-saml");
});

test("duplicate displayed names are exact matches of the list label", () => {
  const duplicates = duplicateDisplayedNames([
    {
      canonicalEmail: "a@example.com",
      profile: { fullname: "Stephen Finnis" },
    },
    {
      canonicalEmail: "b@example.com",
      profile: { fullname: "Stephen Finnis" },
    },
    {
      canonicalEmail: "c@example.com",
      profile: { fullname: "Ada Lovelace" },
    },
    {
      canonicalEmail: "same@example.com",
      profile: { fullname: null, email: null },
    },
    {
      canonicalEmail: "same@example.com",
      profile: { fullname: "", email: "" },
    },
  ]);
  expect(duplicates.has("Stephen Finnis")).toBe(true);
  expect(duplicates.has("Ada Lovelace")).toBe(false);
  expect(duplicates.has("same@example.com")).toBe(true);
  expect(
    displayedParticipantName({
      canonicalEmail: "fallback@example.com",
      profile: { fullname: null, email: "profile@example.com" },
    })
  ).toBe("profile@example.com");
});
