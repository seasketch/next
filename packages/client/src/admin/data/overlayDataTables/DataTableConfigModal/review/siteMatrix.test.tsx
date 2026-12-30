import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react";
import { AuthoringSiteMatrix } from "@seasketch/data-tables";
import {
  matrixCategories,
  matrixCoverage,
  matrixScale,
  sitePosition,
} from "./siteMatrix";
import SiteMatrixGrid from "./siteMatrixGrid";
import GroupComparison from "./GroupComparison";

jest.mock("mapbox-gl", () => ({ supported: () => false }));
jest.mock("react-i18next", () => {
  // Use the client's namespace separator. A simple interpolation mock hides
  // labels that are accidentally parsed as namespaces.
  const i18n = require("i18next").createInstance();
  i18n.init({
    lng: "en",
    resources: { en: {} },
    keySeparator: false,
    nsSeparator: ":",
  });
  return { useTranslation: () => ({ t: i18n.getFixedT(null, "admin:data") }) };
});

const matrix: AuthoringSiteMatrix = {
  orientation: "north-south",
  latSpanKm: 20,
  lonSpanKm: 10,
  sites: ["Point", "Cove", "Rock"].map((label, index) => ({
    label,
    joinKey: String(index),
    matchedInOverlay: true,
    totalReplicates: 0,
    totalEvents: 0,
    totalObservations: 0,
  })),
  dimensionColumn: "method",
  dimensionValues: ["boat", "shore"],
  cells: [
    [0, 0, 3, 5, 0, 2, 0],
    [0, 0, 4, 4, 10, 6, 1],
    [0, 2, 2, 2, 4, 1, 0],
    [1, 0, 1, 1, 1, 1, 0],
    [1, 1, 1, 1, 1, 1, 1],
  ],
};

describe("site coverage", () => {
  it("preserves category-specific distinct counts and separates zero from a gap", () => {
    const view = matrixCoverage(matrix, 3, 0, 4, "");
    expect(view.rows[0].cells.get(0)).toEqual([0, 0, 3, 5, 0, 2, 0]);
    expect(view.rows[0].units).toBe(5);
    expect(view.rows[1].cells.has(1)).toBe(false);
    expect(view.rows).toHaveLength(2);
    expect(view).toMatchObject({
      sitesPerPeriod: [2, 0, 1],
      activeSites: 2,
      activePeriods: 2,
      occupied: 3,
      commonSites: 1,
      max: 10,
    });
  });

  it("searches names and IDs while keeping colors comparable", () => {
    const byName = matrixCoverage(matrix, 3, 0, 2, " COVE ");
    const byId = matrixCoverage(matrix, 3, 0, 2, "1");
    expect(byName).toEqual(byId);
    expect(byName.rows).toHaveLength(1);
    expect(byName.sitesPerPeriod).toEqual([1, 0, 0]);
    expect(byName.max).toBe(4);
    expect(matrixCoverage(matrix, 3, 0, 2, "Rock").commonSites).toBe(0);
  });

  it("does not present a stale or incomplete breakdown as distinct totals", () => {
    expect(matrixCategories(matrix, null)).toBeNull();
    expect(matrixCategories(matrix, "campus")).toBeNull();
    expect(
      matrixCategories({ ...matrix, dimensionValues: [] }, "method")
    ).toBeNull();
    expect(
      matrixCategories({ ...matrix, dimensionValues: ["one"] }, "method")
    ).toBeNull();
    expect(
      matrixCategories({ ...matrix, dimensionColumn: null }, null)
    ).toBeNull();
    const categories = matrixCategories(matrix, "method");
    expect(
      categories?.map(({ value, sites, units }) => [value, sites.size, units])
    ).toEqual([
      ["boat", 2, 6],
      ["shore", 2, 5],
    ]);
    expect(Array.from(categories![0].sitesByPeriod.entries())).toEqual([
      [0, 2],
      [2, 1],
    ]);
    const select = jest.fn();
    const { getByRole } = render(
      <GroupComparison
        column="method"
        groups={categories!}
        labels={["2010", "2011", "2012"]}
        periodLabel="Years with records"
        units="Samples"
        onSelect={select}
      />
    );
    expect(getByRole("button", { name: /boat/ }).textContent).toContain(
      "2 (2010–2012)"
    );
    fireEvent.click(getByRole("button", { name: /shore/ }));
    expect(select).toHaveBeenCalledWith(categories![1]);
  });

  it("only maps matched sites with finite coordinates, including zero longitude and latitude", () => {
    const row = matrixCoverage(matrix, 3, 0, 2, "").rows[0];
    expect(sitePosition(row)).toBeNull();
    const site = { ...row.site, lat: 0, lon: 0 };
    expect(sitePosition({ ...row, site })).toEqual([0, 0]);
    expect(sitePosition({ ...row, site: { ...site, lat: NaN } })).toBeNull();
    expect(
      sitePosition({ ...row, site: { ...site, matchedInOverlay: false } })
    ).toBeNull();
  });

  it("loads the map only after opening it and lets users collapse it again", () => {
    const coverage = matrixCoverage(matrix, 3, 0, 2, "");
    coverage.rows[0].site = { ...coverage.rows[0].site, lat: 34, lon: -120 };
    const { getByRole, queryByLabelText } = render(
      <SiteMatrixGrid
        coverage={coverage}
        labels={["2010", "2011", "2012"]}
        metric={2}
        metricLabels={{ 2: "Units" }}
        siteOrder="Sites"
        periodLabel="Years with records"
      />
    );
    const toggle = getByRole("button", { name: "Show map" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(queryByLabelText("Map color")).toBeNull();
    fireEvent.click(toggle);
    expect(getByRole("button", { name: "Hide map" })).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(queryByLabelText("Map color")).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("supports an unsplit synthetic period without assuming dates", () => {
    const unsplit: AuthoringSiteMatrix = {
      ...matrix,
      dimensionColumn: null,
      dimensionValues: undefined,
      cells: [[1, 0, 8, 8, 2, 0]],
    };
    expect(matrixCategories(unsplit, null)).toEqual([]);
    expect(matrixCategories(unsplit, "method")).toBeNull();
    const view = matrixCoverage(unsplit, 1, undefined, 5, "");
    expect(view.sitesPerPeriod).toEqual([1]);
    expect(view.max).toBe(0);
    expect(matrixScale(view.max)).toEqual([]);
  });

  it.each([1, 2, 3, 5, 19, 257000])(
    "covers 1 through %i with contiguous bands",
    (max) => {
      const bands = matrixScale(max);
      expect(bands[0].min).toBe(1);
      expect(bands[bands.length - 1].max).toBe(max);
      bands
        .slice(1)
        .forEach((band, i) => expect(band.min).toBe(bands[i].max + 1));
    }
  );

  it("fills a tall scrollport without intercepting navigation keys", () => {
    const coverage = matrixCoverage(
      {
        ...matrix,
        sites: Array(20).fill(matrix.sites).flat(),
        cells: Array.from({ length: 60 }, (_, i) => [i, 0, 1, 1, 1, 1, 0]),
      },
      3,
      0,
      2,
      ""
    );
    const viewport = jest
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const header = jest
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(80);
    try {
      const { getByRole, container } = render(
        <SiteMatrixGrid
          coverage={coverage}
          labels={["2010", "2011", "2012"]}
          metric={2}
          metricLabels={{ 2: "Units" }}
          siteOrder="Sites"
          periodLabel="Years with records"
        />
      );
      const grid = getByRole("table");
      expect(container.querySelector('[aria-rowindex="21"]')).not.toBeNull();
      expect(grid.hasAttribute("tabindex")).toBe(false);
      expect(fireEvent.keyDown(grid, { key: "PageDown" })).toBe(true);
      expect(fireEvent.keyDown(grid, { key: "ArrowRight" })).toBe(true);
      expect(grid.scrollTop).toBe(0);
    } finally {
      viewport.mockRestore();
      header.mockRestore();
    }
  });

  it("shows cell details on hover or tap and dismisses them on leave or scroll", async () => {
    const coverage = matrixCoverage(
      {
        ...matrix,
        sites: Array(200).fill(matrix.sites).flat(),
        cells: matrix.cells
          .filter((cell) => cell[6] === 0)
          .map(([a, b, c, d, e, f]) => [a, b, c, d, e, f]),
      },
      120,
      undefined,
      2,
      ""
    );
    const { container, getByRole, findByRole, queryByRole } = render(
      <SiteMatrixGrid
        coverage={coverage}
        labels={Array.from({ length: 120 }, (_, i) => String(1900 + i))}
        metric={2}
        metricLabels={{ 2: "Units" }}
        siteOrder="Sites"
        periodLabel="Years with records"
      />
    );
    const grid = getByRole("table");
    expect(container.querySelectorAll('[role="row"]').length).toBeLessThan(20);
    const cells = container.querySelectorAll('[role="cell"]');
    expect(queryByRole("status")).toBeNull();
    expect(queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(cells[0]);
    const detail = await findByRole("tooltip");
    expect(detail.textContent).toContain("2 sites with records in 1900");
    expect(detail.textContent).toContain("Units3");
    fireEvent.mouseLeave(cells[0]);
    expect(queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(cells[1]);
    expect((await findByRole("tooltip")).textContent).toContain("No records");
    fireEvent.mouseLeave(cells[1]);
    fireEvent.click(cells[2]);
    expect((await findByRole("tooltip")).textContent).toContain("Units2");
    fireEvent.scroll(grid, { target: { scrollTop: 26 * 580 } });
    expect(queryByRole("tooltip")).toBeNull();
    expect(container.querySelector('[aria-rowindex="582"]')).not.toBeNull();

    // After scrolling dismisses the tooltip, hovering or moving within a
    // scrolled cell re-opens it, and moving directly between adjacent cells
    // keeps the tooltip mounted without changing column-header font weight.
    const scrolledCells = container.querySelectorAll('[role="cell"]');
    expect((grid as HTMLElement).style.overflowAnchor).toBe("none");
    fireEvent.mouseMove(scrolledCells[0]);
    const scrolledTip = await findByRole("tooltip");
    expect(scrolledTip).toBeTruthy();
    const headers = container.querySelectorAll('[role="columnheader"]');
    // headers[0] is the site-order corner; headers[1] is the active column
    expect(headers[1].className).not.toContain("font-semibold");
    expect(headers[1].className).not.toContain("font-bold");

    fireEvent.mouseLeave(scrolledCells[0], { relatedTarget: scrolledCells[1] });
    expect(queryByRole("tooltip")).not.toBeNull();
    fireEvent.mouseEnter(scrolledCells[1], { relatedTarget: scrolledCells[0] });
    expect(await findByRole("tooltip")).toBeTruthy();

    // Leaving to a non-cell (e.g. rowheader) dismisses the tooltip.
    const rowHeader = container.querySelector('[role="rowheader"]');
    fireEvent.mouseLeave(scrolledCells[1], { relatedTarget: rowHeader });
    expect(queryByRole("tooltip")).toBeNull();
  });
});
