import {
  hasRasterNodata,
  nodataAlphaCalcExpression,
  rasterPixelIsNodata,
} from "../src/rasterNodata";

describe("rasterNodata", () => {
  test("hasRasterNodata treats NaN as a present sentinel", () => {
    expect(hasRasterNodata(null)).toBe(false);
    expect(hasRasterNodata(undefined)).toBe(false);
    expect(hasRasterNodata(0)).toBe(true);
    expect(hasRasterNodata(-32768)).toBe(true);
    expect(hasRasterNodata(NaN)).toBe(true);
  });

  test("rasterPixelIsNodata matches NaN pixels and NaN sentinels", () => {
    expect(rasterPixelIsNodata(NaN, NaN)).toBe(true);
    expect(rasterPixelIsNodata(NaN, -32768)).toBe(true);
    expect(rasterPixelIsNodata(NaN, null)).toBe(true);
    expect(rasterPixelIsNodata(1.5, NaN)).toBe(false);
    expect(rasterPixelIsNodata(-32768, -32768)).toBe(true);
    expect(rasterPixelIsNodata(12, -32768)).toBe(false);
    expect(rasterPixelIsNodata(0, null)).toBe(false);
  });

  test("nodataAlphaCalcExpression uses A==A for a NaN sentinel", () => {
    expect(nodataAlphaCalcExpression(NaN)).toBe("255*(A==A)");
    expect(nodataAlphaCalcExpression(-32768)).toBe(
      "255*((A==A)*(A!=-32768))",
    );
  });
});
