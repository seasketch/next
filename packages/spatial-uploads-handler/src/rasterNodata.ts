/**
 * Raster nodata helpers.
 *
 * GDAL reports IEEE NaN as a nodata sentinel for many Float32 GeoTIFFs
 * (including files written by R). NaN is falsy in JavaScript, and
 * `NaN === NaN` is false, so callers must not use truthiness or equality
 * alone when deciding whether a pixel is nodata.
 */

export function hasRasterNodata(
  noDataValue: number | null | undefined,
): noDataValue is number {
  return noDataValue !== null && noDataValue !== undefined;
}

export function rasterPixelIsNodata(
  value: number,
  noDataValue: number | null | undefined,
): boolean {
  if (Number.isNaN(value)) {
    return true;
  }
  if (!hasRasterNodata(noDataValue) || Number.isNaN(noDataValue)) {
    return false;
  }
  return value === noDataValue;
}

/**
 * gdal_calc expression that writes 255 for valid pixels and 0 for nodata.
 * `A==A` is false for NaN, so NaN samples become transparent even when the
 * declared nodata sentinel is a finite number.
 */
export function nodataAlphaCalcExpression(noDataValue: number): string {
  if (Number.isNaN(noDataValue)) {
    return "255*(A==A)";
  }
  return `255*((A==A)*(A!=${noDataValue}))`;
}
