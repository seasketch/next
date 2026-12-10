import { createHash } from "crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
} from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { getR2Object, headR2Object } from "../remotes";

const CACHE_DIR = path.join(tmpdir(), "dt-v2-cache");
const MAX_CACHE_BYTES = 512 * 1024 * 1024; // 512 MB cap safe for Lambda /tmp

function ensureCacheDir(): string {
  mkdirSync(CACHE_DIR, { recursive: true });
  return CACHE_DIR;
}

function cacheKeyHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 24);
}

function sanitizeToken(token: string): string {
  return token.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48);
}

/**
 * Evicts the least-recently-touched files from `/tmp/dt-v2-cache` when total
 * size exceeds `MAX_CACHE_BYTES`. Best-effort; never throws.
 */
function evictCacheIfNeeded(keepFile?: string): void {
  try {
    const dir = ensureCacheDir();
    const entries = readdirSync(dir)
      .filter((name) => !name.endsWith(".tmp"))
      .map((name) => {
        const full = path.join(dir, name);
        try {
          const st = statSync(full);
          return { full, size: st.size, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((e): e is { full: string; size: number; mtimeMs: number } => e !== null);

    let total = entries.reduce((sum, e) => sum + e.size, 0);
    if (total <= MAX_CACHE_BYTES) return;

    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= MAX_CACHE_BYTES * 0.8) break;
      if (keepFile && entry.full === keepFile) continue;
      try {
        unlinkSync(entry.full);
        total -= entry.size;
      } catch {
        // ignore concurrent eviction
      }
    }
  } catch {
    // ignore cache eviction errors
  }
}

/**
 * Downloads an R2 object into `/tmp/dt-v2-cache/` keyed by `(remote, etag)`,
 * returning the cached local path immediately on warm hits.
 *
 * Also supports `file://` or direct local absolute paths for unit tests and
 * local CLI smoke-test runs without requiring R2 credentials.
 */
export async function getCachedRemoteFile(
  remote: string,
  options: { prefix: string; ext: string; optional?: boolean },
): Promise<string | null> {
  if (remote.startsWith("file://")) {
    const localPath = remote.slice("file://".length);
    if (existsSync(localPath)) return localPath;
    if (options.optional) return null;
    throw new Error(`Local file not found: ${localPath}`);
  }
  if (path.isAbsolute(remote)) {
    if (existsSync(remote)) return remote;
    if (options.optional) return null;
    throw new Error(`Local file not found: ${remote}`);
  }

  const dir = ensureCacheDir();
  const meta = await headR2Object(remote);
  if (!meta) {
    if (options.optional) return null;
    throw new Error(`Remote object not found: ${remote}`);
  }
  const etagToken = meta.etag ? sanitizeToken(meta.etag) : "noetag";
  const filename = `${sanitizeToken(options.prefix)}-${cacheKeyHash(remote)}-${etagToken}${options.ext}`;
  const targetPath = path.join(dir, filename);

  if (existsSync(targetPath)) {
    try {
      const now = new Date();
      utimesSync(targetPath, now, now);
    } catch {
      // ignore touch failures
    }
    return targetPath;
  }

  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await getR2Object(remote, tmpPath);
    renameSync(tmpPath, targetPath);
    evictCacheIfNeeded(targetPath);
    return targetPath;
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function getCacheDir(): string {
  return ensureCacheDir();
}
