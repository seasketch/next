import {
  authProviderLabel,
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
