import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ResetIcon } from "@radix-ui/react-icons";
import mapboxgl from "mapbox-gl";
import { FeatureCollection, Point } from "geojson";
import { boundsExpandedByKm } from "../../../../../reports/widgets/distancePathBounds";
import { formatCount } from "../previewInsights";
import { MatrixCoverage, matrixScale, sitePosition } from "./siteMatrix";
import CoverageTooltip from "./CoverageTooltip";

const SOURCE = "review-sites";
const fit = { padding: 34, maxZoom: 13, duration: 0 };

export default function SiteCoverageMap({
  hidden,
  rows,
  unitsLabel,
  periodLabel,
  selected,
  onSelect,
}: {
  hidden: boolean;
  rows: MatrixCoverage["rows"];
  unitsLabel: string;
  periodLabel: string;
  selected?: number;
  onSelect: (index: number) => void;
}) {
  const { t } = useTranslation("admin:data");
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<mapboxgl.Map>();
  const [failed, setFailed] = useState(false);
  const [periods, setPeriods] = useState(Boolean(periodLabel));
  const [hovered, setHovered] = useState<{
    index: number;
    anchor: { getBoundingClientRect: () => DOMRect };
  }>();
  const dismiss = useCallback(() => setHovered(undefined), []);
  const select = useRef(onSelect);
  select.current = onSelect;
  const { points, bounds } = useMemo(() => {
    const points = rows.flatMap((row, index) => {
      const coordinates = sitePosition(row);
      return coordinates
        ? [{ index, coordinates, units: row.units, periods: row.cells.size }]
        : [];
    });
    return {
      points,
      bounds: boundsExpandedByKm(
        points.map((p) => p.coordinates),
        0.1
      ),
    };
  }, [rows]);
  const initialBounds = useRef(bounds);
  const west = bounds?.[0][0];
  const south = bounds?.[0][1];
  const east = bounds?.[1][0];
  const north = bounds?.[1][1];
  const { data, bands } = useMemo(() => {
    const value = (p: (typeof points)[number]) =>
      periods ? p.periods : p.units;
    const bands = matrixScale(
      points.reduce((n, p) => Math.max(value(p), n), 0)
    );
    const data: FeatureCollection<Point> = {
      type: "FeatureCollection",
      features: points.map((p) => ({
        type: "Feature",
        id: p.index,
        geometry: { type: "Point", coordinates: p.coordinates },
        properties: {
          value: value(p),
          color:
            bands.find((b) => value(p) <= b.max && value(p) >= b.min)?.color ??
            "#9ca3af",
        },
      })),
    };
    return { data, bands };
  }, [points, periods]);

  useEffect(() => {
    if (
      !container.current ||
      !process.env.REACT_APP_MAPBOX_ACCESS_TOKEN ||
      !mapboxgl.supported()
    ) {
      setFailed(true);
      return;
    }
    const instance = new mapboxgl.Map({
      container: container.current,
      accessToken: process.env.REACT_APP_MAPBOX_ACCESS_TOKEN,
      style: "mapbox://styles/mapbox/light-v11",
      bounds: initialBounds.current ?? undefined,
      fitBoundsOptions: fit,
      projection: { name: "mercator" },
      scrollZoom: false,
      dragRotate: false,
      attributionControl: false,
    });
    instance.addControl(new mapboxgl.NavigationControl({ showCompass: false }));
    instance.addControl(new mapboxgl.AttributionControl({ compact: true }));
    const observer = new ResizeObserver(() => {
      if (container.current?.clientWidth) instance.resize();
    });
    observer.observe(container.current);
    instance.on("error", () => {
      if (!instance.getStyle()?.layers?.length) setFailed(true);
    });
    instance.on("load", () => {
      instance.addSource(SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      instance.addLayer({
        id: SOURCE,
        type: "circle",
        source: SOURCE,
        layout: { "circle-sort-key": ["get", "value"] },
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["case", ["==", ["get", "value"], 0], 2.5, 4.5],
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 1,
        },
      });
      instance.addLayer({
        id: "review-selected",
        type: "circle",
        source: SOURCE,
        paint: {
          "circle-color": "transparent",
          "circle-radius": 7,
          "circle-stroke-color": "#0f172a",
          "circle-stroke-width": 2,
          "circle-stroke-opacity": [
            "case",
            ["boolean", ["feature-state", "selected"], false],
            1,
            0,
          ],
        },
      });
      instance.on("mousemove", SOURCE, (event) => {
        const index = event.features?.[0]?.id;
        if (typeof index !== "number") return;
        const canvas = instance.getCanvas();
        canvas.style.cursor = "pointer";
        const { x, y } = event.point;
        setHovered((prev) =>
          prev?.index === index
            ? prev
            : {
                index,
                anchor: {
                  getBoundingClientRect: () => {
                    const rect = canvas.getBoundingClientRect();
                    return new DOMRect(rect.left + x, rect.top + y, 0, 0);
                  },
                },
              }
        );
      });
      instance.on("movestart", dismiss);
      instance.on("mouseleave", SOURCE, () => {
        instance.getCanvas().style.cursor = "";
        dismiss();
      });
      instance.on("click", SOURCE, (event) => {
        const id = event.features?.[0]?.id;
        if (typeof id === "number") select.current(id);
      });
      setMap(instance);
    });
    return () => {
      observer.disconnect();
      instance.remove();
    };
  }, [dismiss]);

  useEffect(() => {
    if (
      map &&
      !hidden &&
      west !== undefined &&
      south !== undefined &&
      east !== undefined &&
      north !== undefined
    ) {
      map.fitBounds([west, south, east, north], fit);
    }
  }, [map, hidden, west, south, east, north]);
  useEffect(() => {
    const source = map?.getSource(SOURCE);
    if (source?.type === "geojson") source.setData(data);
  }, [map, data]);
  useEffect(() => {
    if (!map) return;
    map.removeFeatureState({ source: SOURCE });
    if (selected !== undefined)
      map.setFeatureState({ source: SOURCE, id: selected }, { selected: true });
  }, [map, selected]);

  const current = hovered && rows[hovered.index];
  return (
    <div
      className={
        hidden
          ? "hidden"
          : "flex min-h-0 min-w-0 flex-col rounded-md border border-gray-200 bg-white"
      }
    >
      <div className="flex items-center gap-2 px-3 py-1.5">
        {periodLabel ? (
          <select
            aria-label={t("Map color")}
            value={periods ? "periods" : "units"}
            onChange={(e) => setPeriods(e.target.value === "periods")}
            className="min-w-0 flex-1 truncate border-0 bg-transparent py-0 pl-0 pr-6 text-xs font-medium text-gray-800"
          >
            <option value="periods">{periodLabel}</option>
            <option value="units">{unitsLabel}</option>
          </select>
        ) : (
          <span className="flex-1">{unitsLabel}</span>
        )}
        <button
          type="button"
          onClick={() => bounds && map?.fitBounds(bounds, fit)}
          title={t("Reset map extent")}
          aria-label={t("Reset map extent")}
          className="p-1 hover:text-blue-700"
        >
          <ResetIcon />
        </button>
      </div>
      <div className="relative min-h-[260px] flex-1 bg-gray-50 md:min-h-0">
        <div className="absolute inset-0" ref={container} />
        {failed && (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center bg-gray-50 p-4"
          >
            {t("Map unavailable. Site records are still listed in the table.")}
          </div>
        )}
        {current && hovered && (
          <CoverageTooltip anchor={hovered.anchor} onDismiss={dismiss}>
            <div className="break-words font-semibold">
              {current.site.label || current.site.joinKey}
            </div>
            {t("{{units}} · {{n}}", {
              units: unitsLabel,
              n: formatCount(current.units),
            })}
            {periodLabel && (
              <div>
                {t("{{periods}} · {{n}}", {
                  periods: periodLabel,
                  n: formatCount(current.cells.size),
                })}
              </div>
            )}
            <div className="text-gray-300">
              {t("Select to jump to this site")}
            </div>
          </CoverageTooltip>
        )}
      </div>
      <div className="flex flex-wrap gap-x-2 gap-y-1 p-2">
        {points.some((p) => !p.periods) && (
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-gray-400" />
            {t("No records")}
          </span>
        )}
        {bands.map(({ min, max, color }) => (
          <span key={min} className="inline-flex items-center gap-1">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: color }}
            />
            {min === max
              ? formatCount(min)
              : t("{{min}}–{{max}}", {
                  min: formatCount(min),
                  max: formatCount(max),
                })}
          </span>
        ))}
        {points.length < rows.length && (
          <span>
            {t("{{n}} sites without map locations", {
              n: formatCount(rows.length - points.length),
            })}
          </span>
        )}
      </div>
    </div>
  );
}
