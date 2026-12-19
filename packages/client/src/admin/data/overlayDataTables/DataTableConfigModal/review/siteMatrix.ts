import { AuthoringSiteMatrix, SiteMatrixCell } from "@seasketch/data-tables";

export type MatrixMetric = 2 | 4 | 5; // units, stored observation rows, checklist

/**
 * The previous preview stays mounted during a request. Never interpret a split
 * response as unsplit (or vice versa): distinct units and subjects can overlap.
 * A requested column may also have been promoted to observation detail and
 * therefore not be available on events.
 */
export function matrixCategories(
  matrix: AuthoringSiteMatrix,
  requested: string | null
) {
  if ((matrix.dimensionColumn ?? null) !== requested) return null;
  const { cells, dimensionValues: values } = matrix;
  if (!requested) {
    return cells.some((cell) => cell[6] !== undefined) ? null : [];
  }
  if (!Array.isArray(values) || !values.length) return null;
  const categories = values.map((value, index) => ({
    value,
    index,
    sites: new Set<number>(),
    sitesByPeriod: new Map<number, number>(),
    units: 0,
  }));
  for (const cell of cells) {
    const index = cell[6];
    const category = index === undefined ? undefined : categories[index];
    if (!category || typeof category.value !== "string") return null;
    category.sites.add(cell[0]);
    // Each cell represents exactly one site, period and dimension value.
    // Units are keyed by site and date, but can appear in several groups.
    const counts = category.sitesByPeriod;
    counts.set(cell[1], (counts.get(cell[1]) ?? 0) + 1);
    category.units += cell[2];
  }
  return categories
    .filter((category) => category.sites.size)
    .sort(
      (a, b) => b.sites.size - a.sites.size || a.value.localeCompare(b.value)
    );
}

export type CoverageGroup = NonNullable<
  ReturnType<typeof matrixCategories>
>[number];

/** Keep the full calendar axis. Only the ungrouped view includes unused sites. */
export function matrixCoverage(
  matrix: AuthoringSiteMatrix,
  periodCount: number,
  category: number | undefined,
  metric: MatrixMetric,
  query: string
) {
  const allRows = matrix.sites.map((site) => ({
    site,
    cells: new Map<number, SiteMatrixCell>(),
    units: 0,
  }));
  let max = 0;
  for (const cell of matrix.cells) {
    const [site, period] = cell;
    if (!allRows[site] || period < 0 || period >= periodCount) continue;
    // Keep a common scale across categories and site searches for comparison.
    max = Math.max(max, cell[metric]);
    if (cell[6] === category) {
      allRows[site].cells.set(period, cell);
      allRows[site].units += cell[2];
    }
  }
  const term = query.trim().toLocaleLowerCase();
  const rows = allRows.filter(
    ({ site, cells }) =>
      (category === undefined || cells.size > 0) &&
      (!term ||
        site.joinKey.toLocaleLowerCase().includes(term) ||
        site.label?.toLocaleLowerCase().includes(term))
  );
  const sitesPerPeriod = Array<number>(periodCount).fill(0);
  let activeSites = 0;
  let occupied = 0;
  for (const { cells } of rows) {
    if (cells.size) activeSites++;
    for (const period of cells.keys()) {
      sitesPerPeriod[period]++;
      occupied++;
    }
  }
  const activePeriods = sitesPerPeriod.filter(Boolean).length;
  const commonSites = rows.filter(
    ({ cells }) => cells.size && cells.size === activePeriods
  ).length;
  return {
    rows,
    sitesPerPeriod,
    activeSites,
    activePeriods,
    commonSites,
    occupied,
    max,
  };
}

export type MatrixCoverage = ReturnType<typeof matrixCoverage>;

export function sitePosition({
  site,
}: MatrixCoverage["rows"][number]): [number, number] | null {
  const { lat, lon } = site;
  if (
    !site.matchedInOverlay ||
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90
  )
    return null;
  return [lon, lat];
}

/** Exact discrete legend, with tighter intervals at the low end for skewed data. */
export function matrixScale(max: number) {
  const colors = ["#bfdbfe", "#7db6fa", "#3b82f6", "#1d4ed8", "#172e78"];
  const bands = [];
  let min = 1;
  for (let i = 0; i < colors.length && min <= max; i++) {
    const upper =
      i === colors.length - 1
        ? max
        : Math.max(min, Math.round(max ** (i / (colors.length - 1))));
    bands.push({ min, max: upper, color: colors[i] });
    min = upper + 1;
  }
  return bands;
}
