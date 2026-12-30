/**
 * Compact per-site occupancy for authoring range bars.
 *
 * Occupancy is stored in canonical join-key order so the client can assemble
 * any display order later (north-south, reversed, east-west, coastline walk)
 * without regenerating the index.
 *
 * NOTE: Do not use `import type` syntax in this package — `packages/client`
 * parses imported modules with an older Babel pipeline during GraphQL codegen.
 */

const B64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64[(triple >> 18) & 63];
    out += B64[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(triple >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[triple & 63] : "=";
  }
  return out;
}

function base64ToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/[^A-Za-z0-9+/=]/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i] ?? "A");
    const b = B64.indexOf(clean[i + 1] ?? "A");
    const cChar = clean[i + 2] ?? "=";
    const dChar = clean[i + 3] ?? "=";
    const c = cChar === "=" ? 0 : B64.indexOf(cChar);
    const d = dChar === "=" ? 0 : B64.indexOf(dChar);
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    bytes.push((triple >> 16) & 255);
    if (cChar !== "=") bytes.push((triple >> 8) & 255);
    if (dChar !== "=") bytes.push(triple & 255);
  }
  return Uint8Array.from(bytes);
}

/** Pack a boolean occupancy vector into a base64 bitset (LSB-first). */
export function encodeSiteOccupancy(flags: readonly boolean[]): string {
  const bytes = new Uint8Array(Math.ceil(flags.length / 8) || 0);
  for (let i = 0; i < flags.length; i++) {
    if (flags[i]) bytes[i >>> 3] |= 1 << (i & 7);
  }
  return bytesToBase64(bytes);
}

/** Read one site from a base64 occupancy bitset. Out-of-range indexes are false. */
export function siteOccupancyBit(encoded: string, index: number): boolean {
  if (!encoded || index < 0 || !Number.isInteger(index)) return false;
  const bytes = base64ToBytes(encoded);
  const byteIndex = index >>> 3;
  if (byteIndex >= bytes.length) return false;
  return (bytes[byteIndex] & (1 << (index & 7))) !== 0;
}

/** Map join key -> occupancy index for the canonical key list. */
export function siteOccupancyIndex(
  keys: readonly string[]
): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < keys.length; i++) {
    index.set(keys[i], i);
  }
  return index;
}

export function compareJoinKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
