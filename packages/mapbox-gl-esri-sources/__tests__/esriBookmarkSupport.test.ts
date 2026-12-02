import { describe, expect, it } from "vitest";
import {
  ImageList,
  resolveOutFieldsForLayer,
  styleForFeatureLayer,
} from "../index";
import { setCanvasPolyfill } from "../src/symbols/utils";
import { setCanvasToDataURLPolyfill } from "../src/ImageList";

function installMinimalCanvasPolyfill() {
  setCanvasPolyfill(() => {
    const noop = () => {};
    return {
      width: 16,
      height: 16,
      getContext: () => ({
        imageSmoothingEnabled: true,
        strokeStyle: "#000",
        fillStyle: "#000",
        lineWidth: 1,
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        stroke: noop,
        fill: noop,
        arc: noop,
        rect: noop,
        closePath: noop,
        save: noop,
        restore: noop,
        translate: noop,
        rotate: noop,
      }),
    } as unknown as HTMLCanvasElement;
  });
  setCanvasToDataURLPolyfill(
    () =>
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
  );
}

describe("ImageList deterministic IDs", () => {
  it("generates deterministic prefixed IDs when idPrefix is provided", () => {
    installMinimalCanvasPolyfill();
    const listA = new ImageList(10.8, undefined, "overlay-1468345");
    const listB = new ImageList(10.8, undefined, "overlay-1468345");

    const pfsSymbol = {
      type: "esriPFS",
      contentType: "image/png",
      imageData: "AAAA",
      width: 12,
      height: 12,
    } as any;
    const pmsSymbol = {
      type: "esriPMS",
      contentType: "image/png",
      imageData: "BBBB",
      width: 12,
      height: 12,
    } as any;
    const sfsSymbol = {
      type: "esriSFS",
      style: "esriSFSBackwardDiagonal",
      color: [0, 128, 64, 255],
    } as any;

    expect([
      listA.addEsriPFS(pfsSymbol),
      listA.addEsriPMS(
        pmsSymbol,
        "https://example.com/arcgis/rest/services/Test/FeatureServer",
        0,
        0
      ),
      listA.addEsriSFS(sfsSymbol),
    ]).toEqual([
      "overlay-1468345-esri-img-0",
      "overlay-1468345-esri-img-1",
      "overlay-1468345-esri-img-2",
    ]);

    expect([
      listB.addEsriPFS(pfsSymbol),
      listB.addEsriPMS(
        pmsSymbol,
        "https://example.com/arcgis/rest/services/Test/FeatureServer",
        0,
        0
      ),
      listB.addEsriSFS(sfsSymbol),
    ]).toEqual([
      "overlay-1468345-esri-img-0",
      "overlay-1468345-esri-img-1",
      "overlay-1468345-esri-img-2",
    ]);
  });

  it("falls back to random UUIDs when idPrefix is omitted", () => {
    const list = new ImageList(10.8);
    const id1 = list.addEsriPFS({
      type: "esriPFS",
      contentType: "image/png",
      imageData: "AAAA",
      width: 12,
      height: 12,
    } as any);
    const id2 = list.addEsriPFS({
      type: "esriPFS",
      contentType: "image/png",
      imageData: "AAAA",
      width: 12,
      height: 12,
    } as any);
    expect(id1).not.toBe(id2);
    expect(id1).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("produces matching symbol IDs across repeated styleForFeatureLayer calls", async () => {
    installMinimalCanvasPolyfill();
    const metadata = {
      currentVersion: 10.9,
      geometryType: "esriGeometryPolygon",
      fields: [
        { name: "objectid", type: "esriFieldTypeOID" },
        { name: "realm", type: "esriFieldTypeString" },
      ],
      drawingInfo: {
        renderer: {
          type: "uniqueValue",
          field1: "realm",
          fieldDelimiter: ",",
          uniqueValueInfos: [
            {
              value: "Marine",
              label: "Marine",
              symbol: {
                type: "esriSFS",
                style: "esriSFSBackwardDiagonal",
                color: [0, 100, 200, 255],
              },
            },
          ],
        },
      },
    };
    const first = await styleForFeatureLayer(
      "https://example.com/arcgis/rest/services/Protected/FeatureServer",
      1,
      "overlay-42",
      metadata
    );
    const second = await styleForFeatureLayer(
      "https://example.com/arcgis/rest/services/Protected/FeatureServer",
      1,
      "overlay-42",
      metadata
    );
    const firstImages = await first.imageList.toJSON();
    const secondImages = await second.imageList.toJSON();
    expect(firstImages.map((i) => i.id)).toEqual(["overlay-42-esri-img-0"]);
    expect(secondImages.map((i) => i.id)).toEqual(["overlay-42-esri-img-0"]);
    expect((first.layers[0] as any).paint["fill-pattern"]).toBe(
      "overlay-42-esri-img-0"
    );
  });
});

describe("resolveOutFieldsForLayer", () => {
  const wdpaLayer = {
    objectIdField: "objectid",
    fields: [
      { name: "objectid", type: "esriFieldTypeOID" },
      { name: "realm", type: "esriFieldTypeString" },
      { name: "marine", type: "esriFieldTypeString" },
      { name: "desig_eng", type: "esriFieldTypeString" },
    ],
  };

  it("returns * when outFields is undefined or *", () => {
    expect(resolveOutFieldsForLayer(undefined, wdpaLayer)).toBe("*");
    expect(resolveOutFieldsForLayer("*", wdpaLayer)).toBe("*");
    expect(resolveOutFieldsForLayer(["realm", "*"], wdpaLayer)).toBe("*");
  });

  it("always includes the canonical OID field and matches case-insensitively", () => {
    expect(resolveOutFieldsForLayer(["REALM"], wdpaLayer)).toBe(
      "objectid,realm"
    );
    expect(resolveOutFieldsForLayer([], wdpaLayer)).toBe("objectid");
  });

  it("drops unknown field names that do not exist on the layer", () => {
    expect(
      resolveOutFieldsForLayer(["realm", "nonexistent_expr_token"], wdpaLayer)
    ).toBe("objectid,realm");
  });

  it("falls back toesriFieldTypeOID or OBJECTID when objectIdField is absent", () => {
    expect(
      resolveOutFieldsForLayer(["marine"], {
        fields: [
          { name: "FID", type: "esriFieldTypeOID" },
          { name: "marine", type: "esriFieldTypeString" },
        ],
      })
    ).toBe("FID,marine");
    expect(resolveOutFieldsForLayer(["marine"], undefined)).toBe(
      "OBJECTID,marine"
    );
  });
});
