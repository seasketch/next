import {
  buildArcgisExportUrl,
  requestFeatureLayerExportKey,
} from "../tasks/beginFeatureLayerConversion";

function mockFetchResponse(body: string, status = 200, statusText = "OK") {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => body,
  };
}

describe("beginFeatureLayerConversion export request", () => {
  it("encodes location and uses default export origin", () => {
    const location =
      "https://gis.myfwc.com/mapping/rest/services/Open_Data/Artificial_Reef_Locations_in_Florida/MapServer/12";
    const built = new URL(buildArcgisExportUrl(location));
    expect(built.origin).toBe("https://arcgis-export.seasketch.org");
    expect(built.searchParams.get("store")).toBe("true");
    expect(built.searchParams.get("includeAttachments")).toBe("true");
    expect(built.searchParams.get("location")).toBe(location);
  });

  it("honors a custom export base URL", () => {
    const built = new URL(
      buildArcgisExportUrl(
        "https://example.com/MapServer/0?token=abc&foo=bar",
        "http://127.0.0.1:8799"
      )
    );
    expect(built.origin).toBe("http://127.0.0.1:8799");
    expect(built.searchParams.get("location")).toBe(
      "https://example.com/MapServer/0?token=abc&foo=bar"
    );
  });

  it("returns the staged object key on HTTP 200", async () => {
    const fakeFetch = jest.fn().mockResolvedValue(
      mockFetchResponse(
        JSON.stringify({
          key: "12797d04-d739-47b1-8781-365a5fa5f531/Artificial Reef Locations in Florida.geojson.json",
        })
      )
    );

    const key = await requestFeatureLayerExportKey(
      "https://gis.myfwc.com/mapping/rest/services/Open_Data/Artificial_Reef_Locations_in_Florida/MapServer/12",
      fakeFetch as unknown as typeof fetch
    );
    expect(key).toBe(
      "12797d04-d739-47b1-8781-365a5fa5f531/Artificial Reef Locations in Florida.geojson.json"
    );
  });

  it("throws with the export service error message on non-OK HTTP responses", async () => {
    const fakeFetch = jest
      .fn()
      .mockResolvedValue(
        mockFetchResponse("ArcGIS service exploded", 400, "Bad Request")
      );

    await expect(
      requestFeatureLayerExportKey(
        "https://example.com/MapServer/0",
        fakeFetch as unknown as typeof fetch
      )
    ).rejects.toThrow("Export service returned HTTP 400: ArcGIS service exploded");
  });

  it("throws when JSON response omits key", async () => {
    const fakeFetch = jest
      .fn()
      .mockResolvedValue(mockFetchResponse(JSON.stringify({})));

    await expect(
      requestFeatureLayerExportKey(
        "https://example.com/MapServer/0",
        fakeFetch as unknown as typeof fetch
      )
    ).rejects.toThrow("Response from export service did not contain object key");
  });
});
