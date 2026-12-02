export const BOOKMARK_CUSTOM_SOURCES_METADATA_KEY = "seasketch:customSources";

export const BLANK_IMAGE_DATA_URI =
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

type StyleLayer = {
  id?: string;
  source?: string;
  filter?: unknown;
  layout?: unknown;
  paint?: unknown;
};

type StyleLike = {
  layers?: StyleLayer[];
  sources?: { [id: string]: unknown };
  terrain?: { source?: string };
  metadata?: unknown;
};

export type BookmarkArcgisVectorSourceDef = {
  sourceId: string;
  type: "arcgis-vector";
  url: string;
  fetchStrategy: "auto" | "raw" | "tiled";
  queryParameters?: { [key: string]: string | number };
  outFields?: string[] | "*";
};

export type BookmarkArcgisDynamicMapserverSourceDef = {
  sourceId: string;
  type: "arcgis-dynamic-mapserver";
  url: string;
  supportHighDpiDisplays?: boolean;
  queryParameters?: { [key: string]: string | number };
  sublayers?: { id: string; opacity?: number }[];
};

export type BookmarkCustomSourceDef =
  | BookmarkArcgisVectorSourceDef
  | BookmarkArcgisDynamicMapserverSourceDef;

export type BookmarkCustomSourceInput =
  | Omit<BookmarkArcgisVectorSourceDef, "outFields">
  | BookmarkArcgisDynamicMapserverSourceDef;

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isQueryParametersMap(
  value: unknown
): value is { [key: string]: string | number } {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (typeof entry !== "string" && typeof entry !== "number") {
      return false;
    }
  }
  return true;
}

function isSublayerEntry(
  value: unknown
): value is { id: string; opacity?: number } {
  if (!isPlainRecord(value) || typeof value.id !== "string") {
    return false;
  }
  if (
    "opacity" in value &&
    value.opacity !== undefined &&
    typeof value.opacity !== "number"
  ) {
    return false;
  }
  return true;
}

export function isBookmarkCustomSourceDef(
  value: unknown
): value is BookmarkCustomSourceDef {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    typeof value.sourceId !== "string" ||
    value.sourceId.length === 0 ||
    typeof value.url !== "string" ||
    value.url.length === 0
  ) {
    return false;
  }
  if (
    "queryParameters" in value &&
    value.queryParameters !== undefined &&
    !isQueryParametersMap(value.queryParameters)
  ) {
    return false;
  }
  if (value.type === "arcgis-vector") {
    if (
      value.fetchStrategy !== "auto" &&
      value.fetchStrategy !== "raw" &&
      value.fetchStrategy !== "tiled"
    ) {
      return false;
    }
    if ("outFields" in value && value.outFields !== undefined) {
      if (value.outFields !== "*") {
        if (
          !Array.isArray(value.outFields) ||
          !value.outFields.every((item) => typeof item === "string")
        ) {
          return false;
        }
      }
    }
    return true;
  }
  if (value.type === "arcgis-dynamic-mapserver") {
    if (
      "supportHighDpiDisplays" in value &&
      value.supportHighDpiDisplays !== undefined &&
      typeof value.supportHighDpiDisplays !== "boolean"
    ) {
      return false;
    }
    if ("sublayers" in value && value.sublayers !== undefined) {
      if (
        !Array.isArray(value.sublayers) ||
        !value.sublayers.every(isSublayerEntry)
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function parseBookmarkCustomSources(
  metadata: unknown
): BookmarkCustomSourceDef[] {
  if (!isPlainRecord(metadata)) {
    return [];
  }
  const raw = metadata[BOOKMARK_CUSTOM_SOURCES_METADATA_KEY];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isBookmarkCustomSourceDef);
}

const LEGACY_FILTER_OPS = new Set([
  "==",
  "!=",
  ">",
  ">=",
  "<",
  "<=",
  "in",
  "!in",
  "has",
  "!has",
]);

/**
 * Inspect Mapbox GL style layers targeting one source and collect referenced
 * feature property names so screenshot rendering can request minimal outFields.
 * Returns "*" when a dynamic property lookup cannot be statically determined.
 */
export function extractReferencedPropertyNames(
  layers: StyleLayer[]
): string[] | "*" {
  const fields = new Set<string>();
  let wildcard = false;

  const visitExpression = (node: unknown, isLegacyFilterContext: boolean) => {
    if (wildcard || node === null || node === undefined) {
      return;
    }
    if (Array.isArray(node)) {
      if (node.length === 0) {
        return;
      }
      const op = node[0];
      if (op === "properties") {
        wildcard = true;
        return;
      }
      if (op === "get" || op === "has") {
        if (node.length === 2) {
          if (typeof node[1] === "string") {
            fields.add(node[1]);
          } else {
            wildcard = true;
          }
          return;
        }
        // 3-argument ["get", key, objectExpr] reads from an evaluated object,
        // not from feature.properties, though objectExpr itself may reference properties.
        for (let i = 1; i < node.length; i++) {
          visitExpression(node[i], false);
        }
        return;
      }
      if (
        isLegacyFilterContext &&
        typeof op === "string" &&
        LEGACY_FILTER_OPS.has(op) &&
        typeof node[1] === "string"
      ) {
        if (node[1] !== "$type" && node[1] !== "$id") {
          fields.add(node[1]);
        }
        for (let i = 2; i < node.length; i++) {
          visitExpression(node[i], false);
        }
        return;
      }
      const childLegacyFilter =
        isLegacyFilterContext &&
        (op === "all" || op === "any" || op === "none");
      for (let i = 1; i < node.length; i++) {
        visitExpression(node[i], childLegacyFilter);
      }
      return;
    }
    if (isPlainRecord(node)) {
      if (
        typeof node.property === "string" &&
        ("stops" in node || "type" in node)
      ) {
        fields.add(node.property);
      }
      for (const key of Object.keys(node)) {
        visitExpression(node[key], false);
      }
    }
  };

  const visitLayoutValue = (value: unknown) => {
    if (wildcard || value === null || value === undefined) {
      return;
    }
    if (typeof value === "string") {
      const tokenRegex = /\{([^{}]+)\}/g;
      let match = tokenRegex.exec(value);
      while (match) {
        if (match[1]) {
          fields.add(match[1]);
        }
        match = tokenRegex.exec(value);
      }
      return;
    }
    visitExpression(value, false);
  };

  for (const layer of layers) {
    if (wildcard) {
      return "*";
    }
    if ("filter" in layer) {
      visitExpression(layer.filter, true);
    }
    if (isPlainRecord(layer.paint)) {
      for (const key of Object.keys(layer.paint)) {
        visitExpression(layer.paint[key], false);
      }
    }
    if (isPlainRecord(layer.layout)) {
      for (const key of Object.keys(layer.layout)) {
        visitLayoutValue(layer.layout[key]);
      }
    }
  }

  if (wildcard) {
    return "*";
  }
  return Array.from(fields).sort();
}

/**
 * Drop sketch, drawing, measure, and filter layers from a captured map style so
 * a bookmark screenshot excludes transient client-only overlays.
 */
export function stripEphemeralLayers<T extends StyleLike>(
  style: T,
  removeLayerIds: string[],
  options?: { keepSketches?: boolean }
): T {
  const remove = new Set(removeLayerIds);
  const keepSketches = Boolean(options?.keepSketches);
  const layers = (style.layers || []).filter((layer) => {
    const id = layer.id || "";
    if (remove.has(id)) {
      return false;
    }
    if (id.indexOf("gl-draw") === 0) {
      return false;
    }
    if (id.indexOf("__measure-") === 0) {
      return false;
    }
    if (id.indexOf("filter-layer-") === 0) {
      return false;
    }
    if (id === "all-cells") {
      return false;
    }
    if (
      !keepSketches &&
      typeof layer.source === "string" &&
      layer.source.indexOf("sketch-") === 0
    ) {
      return false;
    }
    return true;
  });
  const used = new Set<string>();
  for (const layer of layers) {
    if (typeof layer.source === "string") {
      used.add(layer.source);
    }
  }
  if (style.terrain && typeof style.terrain.source === "string") {
    used.add(style.terrain.source);
  }
  const sources: { [id: string]: unknown } = {};
  const originalSources = style.sources || {};
  for (const key of Object.keys(originalSources)) {
    if (used.has(key)) {
      sources[key] = originalSources[key];
    }
  }
  return {
    ...style,
    layers,
    sources,
  };
}

/**
 * Return a copy of `style` prepared for storage and server-side screenshot
 * rendering: inline GeoJSON FeatureCollections populated by ArcGIS FeatureServer
 * custom sources are replaced with empty placeholders plus custom-source
 * hydration metadata, dynamic MapServer image URLs are reset to a 1x1 blank GIF
 * so screenshot.html fetches at the target viewport dimensions, and any inline
 * cached sketch GeoJSON objects are replaced with their canonical sketch URLs.
 */
export function dehydrateBookmarkStyle<T extends StyleLike>(
  style: T,
  customSources: BookmarkCustomSourceInput[],
  sketchUrlResolver?: (sketchId: number) => string | undefined
): T {
  const originalSources = style.sources || {};
  const nextSources: { [id: string]: unknown } = { ...originalSources };
  const styleLayers = style.layers || [];
  const recordedCustomSources: BookmarkCustomSourceDef[] = [];

  for (const def of customSources) {
    if (!(def.sourceId in nextSources)) {
      continue;
    }
    const existing = nextSources[def.sourceId];
    if (def.type === "arcgis-vector") {
      const referencingLayers = styleLayers.filter(
        (layer) => layer.source === def.sourceId
      );
      const outFields = extractReferencedPropertyNames(referencingLayers);
      const attribution =
        isPlainRecord(existing) && typeof existing.attribution === "string"
          ? existing.attribution
          : "";
      nextSources[def.sourceId] = {
        ...(isPlainRecord(existing) ? existing : {}),
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: [],
        },
        attribution,
      };
      recordedCustomSources.push({
        sourceId: def.sourceId,
        type: "arcgis-vector",
        url: def.url,
        fetchStrategy: def.fetchStrategy,
        ...(def.queryParameters && Object.keys(def.queryParameters).length > 0
          ? { queryParameters: { ...def.queryParameters } }
          : {}),
        outFields,
      });
    } else if (def.type === "arcgis-dynamic-mapserver") {
      if (isPlainRecord(existing) && existing.type === "image") {
        nextSources[def.sourceId] = {
          ...existing,
          url: BLANK_IMAGE_DATA_URI,
        };
      }
      recordedCustomSources.push({
        sourceId: def.sourceId,
        type: "arcgis-dynamic-mapserver",
        url: def.url,
        ...(def.supportHighDpiDisplays !== undefined
          ? { supportHighDpiDisplays: def.supportHighDpiDisplays }
          : {}),
        ...(def.queryParameters && Object.keys(def.queryParameters).length > 0
          ? { queryParameters: { ...def.queryParameters } }
          : {}),
        ...(def.sublayers ? { sublayers: def.sublayers.map((s) => ({ ...s })) } : {}),
      });
    }
  }

  if (sketchUrlResolver) {
    for (const sourceKey of Object.keys(nextSources)) {
      const match = /^sketch-(\d+)$/.exec(sourceKey);
      if (!match) {
        continue;
      }
      const existing = nextSources[sourceKey];
      if (
        isPlainRecord(existing) &&
        existing.type === "geojson" &&
        isPlainRecord(existing.data)
      ) {
        const sketchId = parseInt(match[1], 10);
        const resolvedUrl = sketchUrlResolver(sketchId);
        if (resolvedUrl) {
          nextSources[sourceKey] = {
            ...existing,
            data: resolvedUrl,
          };
        }
      }
    }
  }

  const existingMetadata = isPlainRecord(style.metadata)
    ? { ...style.metadata }
    : {};
  if (recordedCustomSources.length > 0) {
    existingMetadata[BOOKMARK_CUSTOM_SOURCES_METADATA_KEY] =
      recordedCustomSources;
  } else {
    delete existingMetadata[BOOKMARK_CUSTOM_SOURCES_METADATA_KEY];
  }

  const hasMetadataKeys = Object.keys(existingMetadata).length > 0;
  return {
    ...style,
    sources: nextSources,
    ...(hasMetadataKeys || style.metadata !== undefined
      ? { metadata: existingMetadata }
      : {}),
  };
}
