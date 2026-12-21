/* eslint-disable i18next/no-literal-string */
import {
  normalizeUrlAccessToken,
  sketchGeojsonDownloadUrl,
} from "./sketchGeojsonDownloadUrl";

const BASE = "https://api.seasketch.test";

describe("sketch geojson download url", () => {
  test("omits a missing token", () => {
    const url = `${BASE}/sketches/97053.geojson.json`;
    expect(sketchGeojsonDownloadUrl(BASE, "97053", null)).toBe(url);
    expect(sketchGeojsonDownloadUrl(BASE, "97053", undefined)).toBe(url);
    expect(sketchGeojsonDownloadUrl(BASE, "97053", false)).toBe(url);
  });

  test("treats null, false, undefined, and whitespace as no token", () => {
    const url = `${BASE}/sketches/97053.geojson.json`;
    for (const token of [
      "null",
      "NULL",
      " null ",
      "false",
      "False",
      " false ",
      "undefined",
      "",
      " ",
      "\t",
      "\n",
    ]) {
      expect(sketchGeojsonDownloadUrl(BASE, "97053", token)).toBe(url);
    }
  });

  test("keeps a real access token", () => {
    expect(normalizeUrlAccessToken("eyJabc.def.ghi")).toBe("eyJabc.def.ghi");
    expect(sketchGeojsonDownloadUrl(BASE, "97053", "eyJabc.def.ghi")).toBe(
      `${BASE}/sketches/97053.geojson.json?token=eyJabc.def.ghi`
    );
    expect(
      sketchGeojsonDownloadUrl(BASE, "97053", "  eyJabc.def.ghi\n")
    ).toBe(`${BASE}/sketches/97053.geojson.json?token=eyJabc.def.ghi`);
  });
});
