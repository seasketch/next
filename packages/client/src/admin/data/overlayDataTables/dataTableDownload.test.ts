import { describe, expect, it } from "@jest/globals";
import {
  csvDownloadFilename,
  parquetDownloadFilename,
  sourceCsvUrlFromParquetUrl,
  withDownloadParam,
} from "./dataTableDownload";

describe("data table downloads", () => {
  it("names csv and parquet downloads from the table name and version", () => {
    expect(csvDownloadFilename("Birds/v2", 3)).toBe("Birds-v2_v3.csv");
    expect(parquetDownloadFilename("Birds/v2", 3)).toBe("Birds-v2_v3.parquet");
    expect(csvDownloadFilename("   ", 1)).toBe("data_v1.csv");
  });

  it("points the csv download at the uploaded filename", () => {
    expect(
      sourceCsvUrlFromParquetUrl(
        "https://uploads.seasketch.org/projects/demo/public/11111111-1111-1111-1111-111111111111/dataTables/upload/data.parquet",
        "Bird counts.csv"
      )
    ).toBe(
      "https://uploads.seasketch.org/projects/demo/public/11111111-1111-1111-1111-111111111111/dataTables/upload/Bird%20counts.csv"
    );
  });

  it("drops an existing query string when building the csv url", () => {
    expect(
      sourceCsvUrlFromParquetUrl(
        "https://uploads.seasketch.org/projects/demo/public/11111111-1111-1111-1111-111111111111/dataTables/upload/data.parquet?download=old.parquet",
        "birds.csv"
      )
    ).toBe(
      "https://uploads.seasketch.org/projects/demo/public/11111111-1111-1111-1111-111111111111/dataTables/upload/birds.csv"
    );
  });

  it("returns null when the parquet url is not a data table object", () => {
    expect(
      sourceCsvUrlFromParquetUrl(
        "https://uploads.seasketch.org/other.csv",
        "birds.csv"
      )
    ).toBeNull();
    expect(sourceCsvUrlFromParquetUrl("not a url", "birds.csv")).toBeNull();
    expect(
      sourceCsvUrlFromParquetUrl(
        "https://uploads.seasketch.org/projects/demo/public/11111111-1111-1111-1111-111111111111/dataTables/upload/data.parquet",
        "../birds.csv"
      )
    ).toBeNull();
  });

  it("sets the download filename query param", () => {
    expect(
      withDownloadParam(
        "https://uploads.seasketch.org/projects/demo/dataTables/upload/birds.csv",
        "birds.csv"
      )
    ).toBe(
      "https://uploads.seasketch.org/projects/demo/dataTables/upload/birds.csv?download=birds.csv"
    );
  });
});
