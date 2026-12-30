import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChevronRightIcon, GlobeIcon } from "@radix-ui/react-icons";
import { useTranslation } from "react-i18next";
import { formatCount } from "../previewInsights";
import {
  MatrixCoverage,
  MatrixMetric,
  matrixScale,
  sitePosition,
} from "./siteMatrix";
import SiteCoverageMap from "./SiteCoverageMap";
import CoverageTooltip from "./CoverageTooltip";

const LABEL_WIDTH = 148;
const ROW_HEIGHT = 26;
const GAP = "#f3f4f6";
const ZERO = "#a1a1aa";

interface ActiveCell {
  row: number;
  column: number;
  anchor?: HTMLDivElement;
}

interface GridProps {
  coverage: MatrixCoverage;
  labels: string[];
  metric: MatrixMetric;
  metricLabels: Partial<Record<MatrixMetric, string>>;
  siteOrder: string;
  periodLabel: string;
}

/** One scroll surface keeps both sticky axes aligned, including with scrollbars. */
export default function SiteMatrixGrid({
  coverage,
  labels,
  metric,
  metricLabels,
  siteOrder,
  periodLabel,
}: GridProps) {
  const { t } = useTranslation("admin:data");
  const { rows, sitesPerPeriod, max } = coverage;
  const grid = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const [rowArea, setRowArea] = useState(ROW_HEIGHT);
  // The sticky header takes up part of the scrollport. Both can resize when
  // the modal, period labels, map, or controls change.
  useLayoutEffect(() => {
    const el = grid.current;
    const head = header.current;
    if (!el || !head) return;
    const measure = () =>
      setRowArea(Math.max(ROW_HEIGHT, el.clientHeight - head.offsetHeight));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(head);
    return () => observer.disconnect();
  }, []);
  const visibleRows = Math.floor(rowArea / ROW_HEIGHT);
  // Defer WebGL and tile requests until first use, then reuse the map on toggles.
  const [mapState, setMapState] = useState<"unopened" | "open" | "closed">(
    "unopened"
  );
  const mapOpen = mapState === "open";
  const hasMap = rows.some((row) => sitePosition(row) !== null);
  const [first, setFirst] = useState(0);
  const [cell, setCell] = useState<ActiveCell | null>(null);
  const dismiss = useCallback(() => setCell(null), []);
  const firstSite = rows[0]?.site.joinKey;
  // Reset the grid after a site search without creating a new WebGL map per keystroke.
  useLayoutEffect(() => {
    setCell(null);
    if (grid.current) {
      grid.current.scrollTop = 0;
      grid.current.scrollLeft = 0;
    }
    setFirst(0);
  }, [rows.length, firstSite]);
  const row = cell && rows[cell.row];
  const column = cell?.column ?? -1;
  const current = row?.cells.get(column);
  const bands = matrixScale(max);
  const peak = Math.max(...sitesPerPeriod);
  const single = labels.length === 1;
  const short = labels.every((label) => label.length <= 4);
  const vertical = labels.length > (short ? 10 : 5);
  const columnWidth = vertical ? 16 : short ? 40 : 84;
  const start = Math.max(0, first - 3);
  const end = Math.min(rows.length, first + visibleRows + 4);

  function selectSite(index: number) {
    const el = grid.current;
    if (!el) return;
    const cells = rows[index].cells;
    const x = cells.keys().next().value ?? 0;
    setCell({ row: index, column: x });
    el.scrollTop =
      Math.max(0, index - Math.floor(visibleRows / 2)) * ROW_HEIGHT;
    const width = (el.scrollWidth - LABEL_WIDTH) / labels.length;
    el.scrollLeft = Math.max(
      0,
      (x + 0.5) * width - (el.clientWidth - LABEL_WIDTH) / 2
    );
  }

  return (
    <div
      className={`relative grid min-h-0 grid-cols-1 gap-2 text-xs tabular-nums text-gray-600 md:flex-1 md:grid-rows-1 ${
        !hasMap
          ? ""
          : mapOpen
          ? "md:grid-cols-[31%_2rem_minmax(0,1fr)]"
          : "md:grid-cols-[2rem_minmax(0,1fr)]"
      }`}
    >
      {hasMap && mapState !== "unopened" && (
        <SiteCoverageMap
          hidden={!mapOpen}
          rows={rows}
          unitsLabel={metricLabels[2]!}
          periodLabel={periodLabel}
          selected={cell?.row}
          onSelect={selectSite}
        />
      )}
      {hasMap && (
        <button
          type="button"
          aria-expanded={mapOpen}
          className="flex items-center justify-center gap-2 rounded-md border border-gray-200 bg-gray-50 py-2 font-medium text-gray-700 hover:border-primary-300 hover:bg-primary-50 hover:text-primary-700 focus-visible:ring-2 focus-visible:ring-primary-500 md:flex-col"
          onClick={() => setMapState(mapOpen ? "closed" : "open")}
        >
          <GlobeIcon aria-hidden="true" />
          <span className="whitespace-nowrap md:rotate-180 md:[writing-mode:vertical-rl]">
            {mapOpen ? t("Hide map") : t("Show map")}
          </span>
          <ChevronRightIcon
            aria-hidden="true"
            className={
              mapOpen ? "-rotate-90 md:rotate-180" : "rotate-90 md:rotate-0"
            }
          />
        </button>
      )}
      <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-gray-200 bg-white">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-200 px-3 py-1.5">
          <span className="font-medium text-gray-800">
            {metricLabels[metric]}
          </span>
          <Swatch color={GAP} text={t("No records")} />
          {metric !== 2 && <Swatch color={ZERO} text={t("0 with records")} />}
          {bands.map(({ min, max, color }) => (
            <Swatch
              key={min}
              color={color}
              text={
                min === max
                  ? formatCount(min)
                  : t("{{min}}–{{max}}", {
                      min: formatCount(min),
                      max: formatCount(max),
                    })
              }
            />
          ))}
        </div>
        <div
          ref={grid}
          role="table"
          aria-label={t("Site coverage")}
          aria-rowcount={rows.length + 1}
          aria-colcount={labels.length + 1}
          style={{ overflowAnchor: "none" }}
          className="min-h-0 max-h-[55vh] overflow-auto overscroll-contain focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-500 md:max-h-none md:flex-1"
          onScroll={(event) => {
            if (cell?.anchor) dismiss();
            setFirst(Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT));
          }}
        >
          <div style={{ minWidth: LABEL_WIDTH + labels.length * columnWidth }}>
            <div
              ref={header}
              role="row"
              className="sticky top-0 z-10 flex items-end border-b border-gray-200 bg-white"
            >
              <div
                role="columnheader"
                className="sticky left-0 z-10 flex shrink-0 flex-col justify-between self-stretch border-r border-gray-200 bg-white px-3 py-2 text-right"
                style={{ width: LABEL_WIDTH }}
              >
                {!single && (
                  <div>
                    <div className="font-medium text-teal-800">
                      {t("Sites with records")}
                    </div>
                    {t("Peak of {{n}}", { n: formatCount(peak) })}
                  </div>
                )}
                <span className="font-medium text-gray-700">{siteOrder}</span>
              </div>
              {labels.map((label, i) => (
                <div
                  key={i}
                  role="columnheader"
                  title={t("{{period}} · {{n}} sites with records", {
                    period: label,
                    n: formatCount(sitesPerPeriod[i]),
                  })}
                  // Keep font-weight constant: changing weight on vertical
                  // labels alters sticky header height and triggers browser
                  // scroll anchoring, which fires onScroll and dismisses the
                  // tooltip whenever the table is scrolled.
                  className={`flex min-w-0 flex-1 flex-col items-center px-px pt-2 ${
                    i === column ? "bg-blue-100 text-blue-900" : ""
                  }`}
                >
                  {!single && (
                    <div className="flex h-[clamp(1rem,8vh_-_2rem,3rem)] w-full max-w-[72px] items-end">
                      <div
                        className="w-full rounded-t-sm bg-teal-600"
                        style={{
                          height: sitesPerPeriod[i]
                            ? `max(2px, ${(100 * sitesPerPeriod[i]) / peak}%)`
                            : 0,
                        }}
                      />
                    </div>
                  )}
                  <span
                    className="whitespace-nowrap py-1.5"
                    style={
                      vertical
                        ? {
                            writingMode: "vertical-rl",
                            transform: "rotate(180deg)",
                          }
                        : undefined
                    }
                  >
                    {label}
                  </span>
                </div>
              ))}
            </div>
            <div
              role="rowgroup"
              style={{
                paddingTop: start * ROW_HEIGHT,
                paddingBottom: (rows.length - end) * ROW_HEIGHT,
              }}
            >
              {rows.slice(start, end).map((entry, i) => (
                <SiteRow
                  key={start + i}
                  index={start + i}
                  entry={entry}
                  labels={labels}
                  metric={metric}
                  max={max}
                  activeColumn={entry === row ? column : -1}
                  hasTooltip={entry === row && Boolean(cell?.anchor)}
                  inspect={setCell}
                  dismiss={dismiss}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
      {cell?.anchor && row && (
        <CoverageTooltip
          id="coverage-details"
          anchor={cell.anchor}
          onDismiss={dismiss}
        >
          <div className="flex items-baseline justify-between gap-4 font-semibold">
            <span>
              {row.site.label && row.site.label !== row.site.joinKey
                ? t("{{label}} ({{key}})", {
                    label: row.site.label,
                    key: row.site.joinKey,
                  })
                : row.site.joinKey}
            </span>
            <span className="shrink-0">{labels[column]}</span>
          </div>
          {!row.site.matchedInOverlay && (
            <div className="text-amber-200">{t("Not on the map layer")}</div>
          )}
          {current ? (
            <dl className="space-y-0.5">
              {([2, 4, 5] as const).map(
                (key) =>
                  metricLabels[key] && (
                    <div
                      key={key}
                      className={`flex justify-between gap-4 ${
                        key === metric ? "font-semibold" : "text-gray-300"
                      }`}
                    >
                      <dt>{metricLabels[key]}</dt>
                      <dd>{formatCount(current[key])}</dd>
                    </div>
                  )
              )}
            </dl>
          ) : (
            <div>{t("No records")}</div>
          )}
          {!single && (
            <div className="space-y-0.5 border-t border-gray-700 pt-1.5 text-gray-300">
              {periodLabel && (
                <div className="flex justify-between gap-4">
                  <span>{periodLabel}</span>
                  <span>{formatCount(row.cells.size)}</span>
                </div>
              )}
              {t("{{n}} sites with records in {{period}}", {
                n: formatCount(sitesPerPeriod[column]),
                period: labels[column],
              })}
            </div>
          )}
        </CoverageTooltip>
      )}
    </div>
  );
}

const SiteRow = memo(function SiteRow({
  entry: { site, cells },
  index,
  labels,
  metric,
  max,
  activeColumn,
  hasTooltip,
  inspect,
  dismiss,
}: {
  entry: MatrixCoverage["rows"][number];
  index: number;
  labels: string[];
  metric: MatrixMetric;
  max: number;
  activeColumn: number;
  hasTooltip: boolean;
  inspect: (cell: ActiveCell) => void;
  dismiss: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const bands = matrixScale(max);
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      className="flex"
      style={{ height: ROW_HEIGHT }}
    >
      <div
        role="rowheader"
        title={site.label || site.joinKey}
        className={`sticky left-0 z-[1] shrink-0 truncate border-r border-gray-200 px-3 py-1 text-right ${
          activeColumn >= 0
            ? "bg-blue-50 font-medium text-blue-900"
            : "bg-white"
        } ${!site.matchedInOverlay ? "!text-amber-700" : ""}`}
        style={{ width: LABEL_WIDTH }}
      >
        {site.label || site.joinKey}
      </div>
      {labels.map((_, column) => {
        const value = cells.get(column)?.[metric];
        const background =
          value === undefined
            ? GAP
            : bands.find((band) => value >= band.min && value <= band.max)
                ?.color ?? ZERO;
        const isActiveWithTooltip = hasTooltip && column === activeColumn;
        const activate = (event: React.MouseEvent<HTMLDivElement>) =>
          inspect({ row: index, column, anchor: event.currentTarget });
        const handleMove = (event: React.MouseEvent<HTMLDivElement>) => {
          if (!isActiveWithTooltip) {
            activate(event);
          }
        };
        const handleLeave = (event: React.MouseEvent<HTMLDivElement>) => {
          const next = event.relatedTarget;
          if (
            next instanceof Element &&
            next.getAttribute("role") === "cell" &&
            event.currentTarget.closest('[role="table"]')?.contains(next)
          ) {
            return;
          }
          dismiss();
        };
        return (
          <div
            key={column}
            role="cell"
            aria-describedby={
              isActiveWithTooltip ? "coverage-details" : undefined
            }
            aria-label={value === undefined ? t("No records") : String(value)}
            onMouseEnter={activate}
            onMouseMove={handleMove}
            onMouseLeave={handleLeave}
            onClick={activate}
            className={`flex min-w-0 flex-1 cursor-crosshair items-center justify-center border border-white ${
              column === activeColumn ? "ring-2 ring-inset ring-gray-900" : ""
            }`}
            style={{ background }}
          >
            {labels.length === 1 && value !== undefined && (
              <span className="rounded bg-white px-1.5 font-medium text-gray-900">
                {formatCount(value)}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
});

function Swatch({ color, text }: { color: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="h-3 w-3 rounded-sm ring-1 ring-inset ring-black/5"
        style={{ background: color }}
      />
      {text}
    </span>
  );
}
