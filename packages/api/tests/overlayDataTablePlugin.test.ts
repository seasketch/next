import { overlayDataTableUrlResolvers } from "../src/plugins/overlayDataTablePlugin";

const SAMPLE_ORGANISM = {
  version: 1,
  column: "species_code",
  valueKind: "scientificName",
  roles: { species_code: "scientificName" },
};

describe("overlayDataTableUrlResolvers", () => {
  const prevUploadsBaseUrl = process.env.UPLOADS_BASE_URL;

  beforeEach(() => {
    delete process.env.UPLOADS_BASE_URL;
  });

  afterAll(() => {
    if (prevUploadsBaseUrl === undefined) {
      delete process.env.UPLOADS_BASE_URL;
    } else {
      process.env.UPLOADS_BASE_URL = prevUploadsBaseUrl;
    }
  });

  test("resolves v1 URLs from parquetUrl and returns null for v2-only fields", () => {
    const table = {
      derivedProductVersion: 1,
      derivedProductRemote: null,
      parquetUrl:
        "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/abc/data.parquet",
      sourceParquetRemote:
        "r2://ssn-tiles/projects/ca/public/src-uuid/dataTables/abc/source.parquet",
      sourceCsvFilename: "kelp_fish.csv",
      organism: SAMPLE_ORGANISM,
    };

    expect(overlayDataTableUrlResolvers.queryUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/abc/query"
    );
    expect(overlayDataTableUrlResolvers.queryV2Url(table)).toBeNull();
    expect(overlayDataTableUrlResolvers.diagnosticsUrl(table)).toBeNull();
    expect(overlayDataTableUrlResolvers.columnStatsUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/abc/column-stats.json"
    );
    expect(overlayDataTableUrlResolvers.orgQueryUrl(table)).toBe(
      "https://uploads.seasketch.org/orgQuery?tables=projects%2Fca%2Fpublic%2Fsrc-uuid%2FdataTables%2Fabc"
    );
    expect(overlayDataTableUrlResolvers.organismCatalogUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/abc/organism-catalog.parquet"
    );
    expect(overlayDataTableUrlResolvers.organismPreviewUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/abc/organism-preview.json"
    );
    expect(overlayDataTableUrlResolvers.originalCsvUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/abc/kelp_fish.csv?download=kelp_fish.csv"
    );
  });

  test("resolves v2 URLs from derivedProductRemote and versioned original.csv", () => {
    const table = {
      derivedProductVersion: 2,
      derivedProductRemote:
        "r2://ssn-tiles/projects/ca/public/src-uuid/dataTables/stable-1/v2/3",
      parquetUrl:
        "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/legacy/data.parquet",
      sourceParquetRemote:
        "r2://ssn-tiles/projects/ca/public/src-uuid/dataTables/stable-1/sources/u1/source.parquet",
      sourceCsvFilename: "benthic swath.csv",
      organism: SAMPLE_ORGANISM,
    };

    expect(overlayDataTableUrlResolvers.queryV2Url(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/stable-1/v2/3/query"
    );
    expect(overlayDataTableUrlResolvers.diagnosticsUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/stable-1/v2/3/diagnostics.json"
    );
    expect(overlayDataTableUrlResolvers.columnStatsUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/stable-1/v2/3/column-stats.json"
    );
    expect(overlayDataTableUrlResolvers.orgQueryUrl(table)).toBe(
      "https://uploads.seasketch.org/orgQuery?tables=projects%2Fca%2Fpublic%2Fsrc-uuid%2FdataTables%2Fstable-1%2Fv2%2F3"
    );
    expect(overlayDataTableUrlResolvers.organismCatalogUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/stable-1/v2/3/organism-catalog.parquet"
    );
    expect(overlayDataTableUrlResolvers.organismPreviewUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/stable-1/v2/3/organism-preview.json"
    );
    expect(overlayDataTableUrlResolvers.originalCsvUrl(table)).toBe(
      "https://uploads.seasketch.org/projects/ca/public/src-uuid/dataTables/stable-1/sources/u1/original.csv?download=benthic+swath.csv"
    );
  });

  test("returns null originalCsvUrl when sourceCsvFilename is null or unsafe", () => {
    const base = {
      sourceParquetRemote:
        "r2://ssn-tiles/projects/ca/public/src-uuid/dataTables/stable-1/sources/u1/source.parquet",
      parquetUrl: "https://uploads.seasketch.org/x/data.parquet",
    };
    expect(
      overlayDataTableUrlResolvers.originalCsvUrl({
        ...base,
        sourceCsvFilename: null,
      })
    ).toBeNull();
    expect(
      overlayDataTableUrlResolvers.originalCsvUrl({
        ...base,
        sourceCsvFilename: "../secret.csv",
      })
    ).toBeNull();
    expect(
      overlayDataTableUrlResolvers.originalCsvUrl({
        ...base,
        sourceCsvFilename: "dir/file.csv",
      })
    ).toBeNull();
  });

  test("returns null organism URLs when organism is absent", () => {
    const table = {
      derivedProductVersion: 2,
      derivedProductRemote:
        "r2://ssn-tiles/projects/ca/public/src-uuid/dataTables/stable-1/v2/1",
      parquetUrl: "https://uploads.seasketch.org/x/data.parquet",
      organism: null,
    };
    expect(overlayDataTableUrlResolvers.orgQueryUrl(table)).toBeNull();
    expect(overlayDataTableUrlResolvers.organismCatalogUrl(table)).toBeNull();
    expect(overlayDataTableUrlResolvers.organismPreviewUrl(table)).toBeNull();
  });
});
