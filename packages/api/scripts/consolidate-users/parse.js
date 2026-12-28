"use strict";

const BASIC_EMAIL_RE = /^[^\s@,;<>"]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const ANGLE_BRACKET_EMAIL_RE = /<([^<>@\s]+@[^<>@\s]+)>/g;

/**
 * Relaxed email parser accepting commas, semicolons, spaces, tabs, newlines,
 * pipes, quotes, and "Display Name <email@example.com>" forms.
 */
function parseEmails(input) {
  const rawList = Array.isArray(input) ? input : [input];
  const emails = [];
  const seen = new Set();
  const invalid = [];

  const addCandidate = (rawToken) => {
    const cleaned = String(rawToken || "")
      .trim()
      .replace(/^["'`(<[\]]+|["'`>),;.\]]+$/g, "")
      .trim()
      .toLowerCase();
    if (!cleaned) {
      return;
    }
    if (!BASIC_EMAIL_RE.test(cleaned)) {
      invalid.push(cleaned);
      return;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      emails.push(cleaned);
    }
  };

  for (const item of rawList) {
    if (item == null) {
      continue;
    }
    let text = String(item);

    // First extract any angle-bracketed emails (e.g. "Jane Doe <jane@example.com>")
    // and strip the surrounding display name on that segment if separated by comma/semicolon/newline.
    const segments = text.split(/[\n,;]+/);
    for (const seg of segments) {
      const trimmedSeg = seg.trim();
      if (!trimmedSeg) {
        continue;
      }
      const angleMatches = [...trimmedSeg.matchAll(ANGLE_BRACKET_EMAIL_RE)];
      if (angleMatches.length > 0) {
        for (const match of angleMatches) {
          addCandidate(match[1]);
        }
        // Also inspect any remaining email-like tokens outside angle brackets in the same segment.
        const remainder = trimmedSeg.replace(ANGLE_BRACKET_EMAIL_RE, " ");
        for (const token of remainder.split(/[\s|]+/)) {
          if (token.includes("@")) {
            addCandidate(token);
          }
        }
      } else {
        for (const token of trimmedSeg.split(/[\s|]+/)) {
          addCandidate(token);
        }
      }
    }
  }

  return { emails, invalid };
}

/**
 * Relaxed positive-integer ID parser accepting commas, semicolons, and whitespace.
 */
function parseUserIds(input) {
  const rawList = Array.isArray(input) ? input : [input];
  const ids = [];
  const seen = new Set();
  const invalid = [];

  for (const item of rawList) {
    if (item == null) {
      continue;
    }
    const tokens = String(item).split(/[\s,;|]+/);
    for (const token of tokens) {
      const trimmed = token.trim();
      if (!trimmed) {
        continue;
      }
      if (!/^\d+$/.test(trimmed)) {
        invalid.push(trimmed);
        continue;
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        invalid.push(trimmed);
        continue;
      }
      if (!seen.has(parsed)) {
        seen.add(parsed);
        ids.push(parsed);
      }
    }
  }

  return { ids, invalid };
}

function parseAuthProvider(sub) {
  if (!sub || typeof sub !== "string") {
    return { raw: null, label: "unknown" };
  }
  const idx = sub.indexOf("|");
  const raw = idx > 0 ? sub.slice(0, idx) : sub;
  const labelMap = {
    auth0: "email/password",
    "google-oauth2": "google",
    github: "github",
    windowslive: "microsoft",
    apple: "apple",
    facebook: "facebook",
    twitter: "twitter",
    orcid: "orcid",
  };
  return {
    raw,
    label: labelMap[raw] || raw,
  };
}

module.exports = {
  parseAuthProvider,
  parseEmails,
  parseUserIds,
};
