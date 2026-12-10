import { createHash } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import * as path from "path";
import { geojson as fgbGeoJson } from "flatgeobuf";
import type { OverlaySitePoint } from "@seasketch/data-tables";
import { getCacheDir, getCachedRemoteFile } from "./cache";

export interface OverlayFeatureIndex {
  byKey: Map<string, OverlaySitePoint>;
  sites: OverlaySitePoint[];
  distinctCount: number;
}

interface SerializedOverlayFeatureIndex {
  sites: OverlaySitePoint[];
  keysWithoutCoords: string[];
}

const MEMORY_CACHE_LIMIT = 32;
const memoryCache = new Map<string, OverlayFeatureIndex>();

function putMemoryCache(key: string, value: OverlayFeatureIndex): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  } else if (memoryCache.size >= MEMORY_CACHE_LIMIT) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) memoryCache.delete(oldest);
  }
  memoryCache.set(key, value);
}

const LABEL_CANDIDATE_KEYS = [
  "name",
  "site_name",
  "sitename",
  "label",
  "title",
  "display_name",
];

type CoordAccumulator = {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
};

function accumulateCoords(coords: unknown, acc: CoordAccumulator): void {
  if (!Array.isArray(coords) || coords.length === 0) return;
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    const lon = coords[0];
    const lat = coords[1];
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      if (lon < acc.minLon) acc.minLon = lon;
      if (lon > acc.maxLon) acc.maxLon = lon;
      if (lat < acc.minLat) acc.minLat = lat;
      if (lat > acc.maxLat) acc.maxLat = lat;
    }
    return;
  }
  for (const child of coords) {
    accumulateCoords(child, acc);
  }
}

function accumulateGeometry(geometry: unknown, acc: CoordAccumulator): void {
  if (!geometry || typeof geometry !== "object") return;
  const g = geometry as {
    type?: string;
    coordinates?: unknown;
    geometries?: unknown[];
  };
  if (g.type === "GeometryCollection" && Array.isArray(g.geometries)) {
    for (const child of g.geometries) {
      accumulateGeometry(child, acc);
    }
    return;
  }
  if (g.coordinates !== undefined) {
    accumulateCoords(g.coordinates, acc);
  }
}

function findProperty(
  props: Record<string, unknown>,
  targetKey: string,
): unknown {
  if (Object.prototype.hasOwnProperty.call(props, targetKey)) {
    return props[targetKey];
  }
  const lower = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(props)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function extractLabel(
  props: Record<string, unknown>,
  joinKey: string,
  overlayJoinColumn: string,
): string | undefined {
  const joinLower = overlayJoinColumn.toLowerCase();
  for (const candidate of LABEL_CANDIDATE_KEYS) {
    if (candidate === joinLower) continue;
    const raw = findProperty(props, candidate);
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed && trimmed !== joinKey) return trimmed;
    }
  }
  return undefined;
}

type GenericFeature = {
  properties?: Record<string, unknown> | null;
  geometry?: unknown;
};

/**
 * Builds an `OverlayFeatureIndex` from an iterable of GeoJSON-like features.
 * Deduplicates multi-feature join keys by merging their bounding boxes.
 */
export function buildOverlayFeatureIndexFromFeatures(
  features: Iterable<GenericFeature>,
  overlayJoinColumn: string,
): OverlayFeatureIndex {
  const accumulators = new Map<
    string,
    { acc: CoordAccumulator; label?: string }
  >();

  for (const feature of features) {
    const props = feature?.properties;
    if (!props || typeof props !== "object") continue;
    const rawJoin = findProperty(props, overlayJoinColumn);
    if (rawJoin === null || rawJoin === undefined) continue;
    const joinKey = String(rawJoin).trim();
    if (!joinKey) continue;

    let entry = accumulators.get(joinKey);
    if (!entry) {
      entry = {
        acc: {
          minLon: Infinity,
          maxLon: -Infinity,
          minLat: Infinity,
          maxLat: -Infinity,
        },
        label: extractLabel(props, joinKey, overlayJoinColumn),
      };
      accumulators.set(joinKey, entry);
    } else if (!entry.label) {
      entry.label = extractLabel(props, joinKey, overlayJoinColumn);
    }

    if (feature.geometry) {
      accumulateGeometry(feature.geometry, entry.acc);
    }
  }

  const byKey = new Map<string, OverlaySitePoint>();
  const sites: OverlaySitePoint[] = [];

  for (const [joinKey, { acc, label }] of accumulators.entries()) {
    const hasCoords =
      Number.isFinite(acc.minLon) &&
      Number.isFinite(acc.maxLon) &&
      Number.isFinite(acc.minLat) &&
      Number.isFinite(acc.maxLat);
    if (hasCoords) {
      const point: OverlaySitePoint = {
        joinKey,
        ...(label ? { label } : {}),
        lon: (acc.minLon + acc.maxLon) / 2,
        lat: (acc.minLat + acc.maxLat) / 2,
      };
      byKey.set(joinKey, point);
      sites.push(point);
    } else {
      byKey.set(joinKey, {
        joinKey,
        ...(label ? { label } : {}),
        lon: Number.NaN,
        lat: Number.NaN,
      });
    }
  }

  return {
    byKey,
    sites,
    distinctCount: byKey.size,
  };
}

/**
 * Parses a local FlatGeobuf (`.fgb`) or GeoJSON (`.geojson`/`.json`) file into
 * an `OverlayFeatureIndex`.
 */
export async function parseOverlayGeometryFile(
  filepath: string,
  overlayJoinColumn: string,
): Promise<OverlayFeatureIndex> {
  const lower = filepath.toLowerCase();
  const buf = readFileSync(filepath);

  // Detect FlatGeobuf magic bytes ("fgb" = 0x66 0x67 0x62) or extension.
  const isFgb =
    lower.endsWith(".fgb") ||
    (buf.length >= 3 && buf[0] === 0x66 && buf[1] === 0x67 && buf[2] === 0x62);

  if (isFgb) {
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const result = fgbGeoJson.deserialize(bytes) as unknown;
    if (
      result &&
      typeof result === "object" &&
      "features" in result &&
      Array.isArray((result as { features: unknown }).features)
    ) {
      return buildOverlayFeatureIndexFromFeatures(
        (result as { features: GenericFeature[] }).features,
        overlayJoinColumn,
      );
    }
    if (
      result &&
      typeof result === "object" &&
      Symbol.asyncIterator in result
    ) {
      const features: GenericFeature[] = [];
      for await (const f of result as AsyncIterable<GenericFeature>) {
        features.push(f);
      }
      return buildOverlayFeatureIndexFromFeatures(features, overlayJoinColumn);
    }
    throw new Error(`Unsupported FlatGeobuf deserialize result for ${filepath}`);
  }

  const parsed = JSON.parse(buf.toString("utf8")) as {
    type?: string;
    features?: GenericFeature[];
  };
  if (parsed?.type === "FeatureCollection" && Array.isArray(parsed.features)) {
    return buildOverlayFeatureIndexFromFeatures(
      parsed.features,
      overlayJoinColumn,
    );
  }
  if (parsed?.type === "Feature") {
    return buildOverlayFeatureIndexFromFeatures(
      [parsed as unknown as GenericFeature],
      overlayJoinColumn,
    );
  }
  throw new Error(`Unsupported GeoJSON payload in ${filepath}`);
}

function hydrateIndex(
  serialized: SerializedOverlayFeatureIndex,
): OverlayFeatureIndex {
  const byKey = new Map<string, OverlaySitePoint>();
  for (const s of serialized.sites) {
    byKey.set(s.joinKey, s);
  }
  for (const key of serialized.keysWithoutCoords) {
    if (!byKey.has(key)) {
      byKey.set(key, { joinKey: key, lon: Number.NaN, lat: Number.NaN });
    }
  }
  return {
    byKey,
    sites: serialized.sites,
    distinctCount: byKey.size,
  };
}

/**
 * Loads and caches the parent overlay feature index (`{ joinKey, label?, lon, lat }[]`)
 * from `overlayGeometryRemote` (`r2://...` or local path). Returns `null` when
 * no geometry remote is configured or when loading fails softly.
 */
export async function loadOverlayFeatureIndex(
  overlayGeometryRemote: string | null | undefined,
  overlayJoinColumn: string | null | undefined,
): Promise<OverlayFeatureIndex | null> {
  if (!overlayGeometryRemote || !overlayJoinColumn) return null;

  const ext = overlayGeometryRemote.toLowerCase().endsWith(".fgb")
    ? ".fgb"
    : ".geojson";
  const localGeomPath = await getCachedRemoteFile(overlayGeometryRemote, {
    prefix: "overlay",
    ext,
    optional: true,
  });
  if (!localGeomPath) return null;

  const memKey = `${localGeomPath}|${overlayJoinColumn}`;
  const cached = memoryCache.get(memKey);
  if (cached) return cached;

  const idxHash = createHash("sha256")
    .update(memKey)
    .digest("hex")
    .slice(0, 24);
  const indexCachePath = path.join(getCacheDir(), `overlay-idx-${idxHash}.json`);

  if (existsSync(indexCachePath)) {
    try {
      const serialized = JSON.parse(
        readFileSync(indexCachePath, "utf8"),
      ) as SerializedOverlayFeatureIndex;
      const hydrated = hydrateIndex(serialized);
      putMemoryCache(memKey, hydrated);
      return hydrated;
    } catch {
      // fall through and rebuild index
    }
  }

  const index = await parseOverlayGeometryFile(localGeomPath, overlayJoinColumn);
  const keysWithoutCoords: string[] = [];
  for (const [k, v] of index.byKey.entries()) {
    if (!Number.isFinite(v.lon) || !Number.isFinite(v.lat)) {
      keysWithoutCoords.push(k);
    }
  }
  try {
    const serialized: SerializedOverlayFeatureIndex = {
      sites: index.sites,
      keysWithoutCoords,
    };
    writeFileSync(indexCachePath, JSON.stringify(serialized));
  } catch {
    // non-fatal disk cache write failure
  }
  putMemoryCache(memKey, index);
  return index;
}
