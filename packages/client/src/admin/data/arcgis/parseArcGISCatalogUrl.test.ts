import { describe, expect, it } from "@jest/globals";
import { normalizeArcGISServerUrl } from "./arcgis";
import {
  catalogDisplayName,
  catalogSelectionFromArcGISLocation,
  isArcGISLayersMetadata,
  folderPathFromCatalogUrl,
  parentFolderPath,
  parseArcGISCatalogLocation,
  resolveCatalogItemUrl,
  stripArcGISLayerIdFromServiceUrl,
  stripArcGISUrlExtras,
} from "./parseArcGISCatalogUrl";

const BC_SUBLAYER =
  "https://maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_human_cultural_economic/MapServer/56";

describe("normalizeArcGISServerUrl", () => {
  it("keeps a nested MapServer sublayer path and drops query strings", () => {
    expect(
      normalizeArcGISServerUrl(
        "https://maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_human_cultural_economic/MapServer/56?f=json"
      )
    ).toEqual({
      baseUrl: "https://maps.gov.bc.ca",
      servicesRoot: "https://maps.gov.bc.ca/arcgis/rest/services",
      location:
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer/56",
    });
  });
});

describe("parseArcGISCatalogLocation", () => {
  it("parses the BC Gov nested-folder MapServer sublayer deep link", () => {
    expect(
      parseArcGISCatalogLocation(
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer/56"
      )
    ).toEqual({
      folders: ["whse"],
      folderPath: "whse",
      serviceName: "bcgw_pub_whse_human_cultural_economic",
      serviceType: "MapServer",
      layerId: 56,
      catalogLocation:
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer",
    });
  });

  it("parses a folder within a folder plus a sublayer id", () => {
    expect(
      parseArcGISCatalogLocation("/folder/subfolder/MyService/MapServer/12")
    ).toEqual({
      folders: ["folder", "subfolder"],
      folderPath: "folder/subfolder",
      serviceName: "MyService",
      serviceType: "MapServer",
      layerId: 12,
      catalogLocation: "/folder/subfolder/MyService/MapServer",
    });
  });

  it("strips a single-digit sublayer id", () => {
    expect(parseArcGISCatalogLocation("/Census/MapServer/3")).toEqual({
      folders: [],
      folderPath: null,
      serviceName: "Census",
      serviceType: "MapServer",
      layerId: 3,
      catalogLocation: "/Census/MapServer",
    });
  });

  it("keeps a MapServer URL that has no sublayer", () => {
    expect(
      parseArcGISCatalogLocation(
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer"
      )
    ).toEqual({
      folders: ["whse"],
      folderPath: "whse",
      serviceName: "bcgw_pub_whse_human_cultural_economic",
      serviceType: "MapServer",
      layerId: null,
      catalogLocation:
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer",
    });
  });

  it("parses FeatureServer sublayer links", () => {
    expect(
      parseArcGISCatalogLocation("/folder/sub/Parcels/FeatureServer/0")
    ).toEqual({
      folders: ["folder", "sub"],
      folderPath: "folder/sub",
      serviceName: "Parcels",
      serviceType: "FeatureServer",
      layerId: 0,
      catalogLocation: "/folder/sub/Parcels/FeatureServer",
    });
  });

  it("treats a folder-only path as folders", () => {
    expect(parseArcGISCatalogLocation("/whse")).toEqual({
      folders: ["whse"],
      folderPath: "whse",
      serviceName: null,
      serviceType: null,
      layerId: null,
      catalogLocation: "/whse",
    });
  });

  it("treats the services root as empty", () => {
    expect(parseArcGISCatalogLocation("/")).toEqual({
      folders: [],
      folderPath: null,
      serviceName: null,
      serviceType: null,
      layerId: null,
      catalogLocation: "/",
    });
  });

  it("ignores query strings and trailing slashes", () => {
    expect(
      parseArcGISCatalogLocation(
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer/56/?f=json"
      )
    ).toMatchObject({
      layerId: 56,
      catalogLocation:
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer",
    });
  });
});

describe("catalogSelectionFromArcGISLocation", () => {
  it("opens the parent MapServer for the issue 838 deep link", () => {
    const selection = catalogSelectionFromArcGISLocation({
      servicesRoot: "https://maps.gov.bc.ca/arcgis/rest/services",
      location:
        "/whse/bcgw_pub_whse_human_cultural_economic/MapServer/56",
    });
    expect(selection.folder).toEqual({
      name: "whse",
      path: "whse",
      url: "https://maps.gov.bc.ca/arcgis/rest/services/whse",
    });
    expect(selection.service).toEqual({
      name: "bcgw_pub_whse_human_cultural_economic",
      type: "MapServer",
      url: "https://maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_human_cultural_economic/MapServer",
    });
    expect(selection.service?.url).not.toMatch(/\/56$/);
  });

  it("opens a nested folder path for folder/subfolder/service/MapServer/id", () => {
    const selection = catalogSelectionFromArcGISLocation({
      servicesRoot: "https://example.com/arcgis/rest/services",
      location: "/folder/subfolder/MyService/MapServer/12",
    });
    expect(selection.folder).toEqual({
      name: "subfolder",
      path: "folder/subfolder",
      url: "https://example.com/arcgis/rest/services/folder/subfolder",
    });
    expect(selection.service).toEqual({
      name: "MyService",
      type: "MapServer",
      url: "https://example.com/arcgis/rest/services/folder/subfolder/MyService/MapServer",
    });
  });
});

describe("resolveCatalogItemUrl", () => {
  it("lists nested folders relative to the current catalog location", () => {
    expect(
      resolveCatalogItemUrl(
        "https://example.com/arcgis/rest/services/folder",
        { name: "subfolder", type: "Folder" }
      )
    ).toBe("https://example.com/arcgis/rest/services/folder/subfolder");
  });

  it("uses a folder name that already includes its parent path", () => {
    expect(
      resolveCatalogItemUrl("https://example.com/arcgis/rest/services", {
        name: "folder/subfolder",
        type: "Folder",
      })
    ).toBe("https://example.com/arcgis/rest/services/folder/subfolder");
  });

  it("builds service URLs from the services root and folder-qualified name", () => {
    expect(
      resolveCatalogItemUrl(
        "https://maps.gov.bc.ca/arcgis/rest/services/whse",
        {
          name: "whse/bcgw_pub_whse_human_cultural_economic",
          type: "MapServer",
        }
      )
    ).toBe(
      "https://maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_human_cultural_economic/MapServer"
    );
  });
});

describe("stripArcGISLayerIdFromServiceUrl", () => {
  it("removes a multi-digit MapServer sublayer id", () => {
    expect(stripArcGISLayerIdFromServiceUrl(BC_SUBLAYER)).toBe(
      "https://maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_human_cultural_economic/MapServer"
    );
  });

  it("leaves a service root unchanged", () => {
    expect(
      stripArcGISLayerIdFromServiceUrl(
        "https://example.com/arcgis/rest/services/Census/MapServer"
      )
    ).toBe("https://example.com/arcgis/rest/services/Census/MapServer");
  });
});

describe("isArcGISLayersMetadata", () => {
  it("accepts a layers array", () => {
    expect(isArcGISLayersMetadata({ layers: [] })).toBe(true);
  });

  it("rejects layer JSON, null, undefined, and non-objects", () => {
    expect(isArcGISLayersMetadata(null)).toBe(false);
    expect(isArcGISLayersMetadata(undefined)).toBe(false);
    expect(isArcGISLayersMetadata("nope")).toBe(false);
    expect(
      isArcGISLayersMetadata({
        id: 56,
        name: "First Nation Community Locations",
        type: "Feature Layer",
      })
    ).toBe(false);
  });
});

describe("folder helpers", () => {
  it("returns the parent of a nested folder path", () => {
    expect(parentFolderPath("folder/subfolder")).toBe("folder");
    expect(parentFolderPath("whse")).toBeNull();
    expect(parentFolderPath(null)).toBeNull();
  });

  it("reads a nested folder path from a catalog folder URL", () => {
    expect(
      folderPathFromCatalogUrl(
        "https://example.com/arcgis/rest/services",
        "https://example.com/arcgis/rest/services/folder/subfolder"
      )
    ).toBe("folder/subfolder");
    expect(
      folderPathFromCatalogUrl(
        "https://example.com/arcgis/rest/services",
        "https://example.com/arcgis/rest/services"
      )
    ).toBeNull();
  });

  it("shows the last segment of a folder-qualified name", () => {
    expect(catalogDisplayName("whse/bcgw_pub_whse_human_cultural_economic")).toBe(
      "bcgw_pub_whse_human_cultural_economic"
    );
    expect(catalogDisplayName("Census")).toBe("Census");
  });

  it("strips query strings", () => {
    expect(stripArcGISUrlExtras("https://example.com/MapServer/56?f=json")).toBe(
      "https://example.com/MapServer/56"
    );
  });
});
