export type ArcGISCatalogServiceType = "MapServer" | "FeatureServer";

export interface ParsedArcGISCatalogLocation {
  folders: string[];
  folderPath: string | null;
  serviceName: string | null;
  serviceType: ArcGISCatalogServiceType | null;
  layerId: number | null;
  /** Path after `/rest/services`, with any trailing layer id removed. */
  catalogLocation: string;
}

export interface ArcGISCatalogSelection {
  catalogLocation: string;
  folder: {
    name: string;
    path: string;
    url: string;
  } | null;
  service: {
    name: string;
    type: ArcGISCatalogServiceType;
    url: string;
  } | null;
}

const SERVICE_TYPES: { [key: string]: ArcGISCatalogServiceType } = {
  MapServer: "MapServer",
  FeatureServer: "FeatureServer",
};

function isServiceType(value: string): value is ArcGISCatalogServiceType {
  return value === "MapServer" || value === "FeatureServer";
}

/** Drop query strings, hashes, and trailing slashes from a REST URL or path. */
export function stripArcGISUrlExtras(value: string): string {
  return value.replace(/[?#].*$/, "").replace(/\/+$/, "");
}

/**
 * Parse the path after `/rest/services` into folders, service, and optional
 * sublayer id. Nested folders and multi-digit layer ids are supported.
 */
export function parseArcGISCatalogLocation(
  location: string
): ParsedArcGISCatalogLocation {
  const cleaned = stripArcGISUrlExtras(location || "");
  const segments = cleaned.split("/").filter((segment) => segment.length > 0);

  let layerId: number | null = null;
  if (
    segments.length >= 2 &&
    /^\d+$/.test(segments[segments.length - 1]) &&
    isServiceType(segments[segments.length - 2])
  ) {
    const layerSegment = segments.pop();
    layerId = layerSegment ? parseInt(layerSegment, 10) : null;
  }

  let serviceType: ArcGISCatalogServiceType | null = null;
  let serviceName: string | null = null;
  let folders: string[] = [];

  if (segments.length >= 1 && isServiceType(segments[segments.length - 1])) {
    serviceType = SERVICE_TYPES[segments[segments.length - 1]];
    if (segments.length >= 2) {
      serviceName = segments[segments.length - 2];
      folders = segments.slice(0, -2);
    } else {
      folders = [];
    }
  } else {
    folders = segments;
  }

  const folderPath = folders.length ? folders.join("/") : null;
  let catalogLocation = "/";
  if (serviceType && serviceName) {
    catalogLocation =
      "/" + [...folders, serviceName, serviceType].join("/");
  } else if (folderPath) {
    catalogLocation = "/" + folderPath;
  }

  return {
    folders,
    folderPath,
    serviceName,
    serviceType,
    layerId,
    catalogLocation,
  };
}

/**
 * Turn a normalized ArcGIS server location into the folder and service the
 * cart should open. Direct sublayer links resolve to the parent MapServer or
 * FeatureServer so metadata requests do not hit a layer endpoint.
 */
export function catalogSelectionFromArcGISLocation(params: {
  servicesRoot: string;
  location: string;
}): ArcGISCatalogSelection {
  const parsed = parseArcGISCatalogLocation(params.location);
  const servicesRoot = stripArcGISUrlExtras(params.servicesRoot);

  const folder = parsed.folderPath
    ? {
        name: parsed.folders[parsed.folders.length - 1],
        path: parsed.folderPath,
        url: servicesRoot + "/" + parsed.folderPath,
      }
    : null;

  const service =
    parsed.serviceType && parsed.serviceName
      ? {
          name: parsed.serviceName,
          type: parsed.serviceType,
          url: servicesRoot + parsed.catalogLocation,
        }
      : null;

  return {
    catalogLocation: parsed.catalogLocation,
    folder,
    service,
  };
}

/**
 * Build a catalog item URL from the folder currently being listed.
 * Folder names from ArcGIS are usually relative to the current listing;
 * service names already include their folder path.
 */
export function resolveCatalogItemUrl(
  catalogLocation: string,
  item: { name: string; type: string }
): string {
  const location = stripArcGISUrlExtras(catalogLocation);
  const servicesRootMatch = location.match(/^(.*?\/rest\/services)/i);
  const servicesRoot = servicesRootMatch ? servicesRootMatch[1] : location;

  if (item.type === "Folder") {
    if (item.name.indexOf("/") !== -1) {
      return servicesRoot + "/" + item.name;
    }
    return location + "/" + item.name;
  }

  return servicesRoot + "/" + item.name + "/" + item.type;
}

export function catalogDisplayName(name: string): string {
  if (name.indexOf("/") !== -1) {
    const parts = name.split("/");
    return parts[parts.length - 1];
  }
  return name;
}

/** Folder path under `/rest/services` from a catalog folder URL. */
export function folderPathFromCatalogUrl(
  servicesRoot: string,
  folderUrl: string
): string | null {
  const root = stripArcGISUrlExtras(servicesRoot);
  const url = stripArcGISUrlExtras(folderUrl);
  if (url === root) {
    return null;
  }
  if (url.indexOf(root + "/") === 0) {
    return url.slice(root.length + 1) || null;
  }
  return null;
}

/** Parent folder path for nested catalog browsing, or null at the root. */
export function parentFolderPath(folderPath: string | null): string | null {
  if (!folderPath) {
    return null;
  }
  const parts = folderPath.split("/").filter((segment) => segment.length > 0);
  if (parts.length <= 1) {
    return null;
  }
  return parts.slice(0, -1).join("/");
}

/**
 * MapServer/FeatureServer metadata must be requested from the service root.
 * A trailing layer id makes ArcGIS return layer JSON with no `layers` array.
 */
export function stripArcGISLayerIdFromServiceUrl(url: string): string {
  const cleaned = stripArcGISUrlExtras(url);
  return cleaned.replace(/\/(MapServer|FeatureServer)\/\d+$/i, "/$1");
}

export function isArcGISLayersMetadata(
  value: unknown
): value is { layers: unknown[] } {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (!("layers" in value)) {
    return false;
  }
  return Array.isArray(value.layers);
}
