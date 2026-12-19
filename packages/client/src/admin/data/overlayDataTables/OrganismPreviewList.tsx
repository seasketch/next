import { OrganismCatalogRow, OrganismResolveConfidence } from "@seasketch/geostats-types";
import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/outline";
import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import INaturalistPhotoCredit from "../../../components/INaturalistThumbnail/INaturalistPhotoCredit";
import INaturalistThumbnail from "../../../components/INaturalistThumbnail/INaturalistThumbnail";
import Spinner from "../../../components/Spinner";
import {
  compactInaturalistAttribution,
  useInaturalistTaxonPhoto,
} from "../../../dataLayers/inaturalistTaxonPhotos";
import {
  OrganismPreviewFilter,
  filterOrganismPreviewRows,
} from "./dataTableOrganismForm";

const DESCRIPTION_PREVIEW_CHARS = 160;

function confidenceBadgeClass(
  confidence: OrganismResolveConfidence,
  light: boolean
) {
  if (light) {
    if (confidence === "high") {
      return "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20";
    }
    return "bg-gray-100 text-gray-600 ring-1 ring-gray-500/20";
  }
  if (confidence === "high") {
    return "bg-emerald-500/20 text-emerald-100 ring-1 ring-emerald-400/30";
  }
  return "bg-white/10 text-gray-300 ring-1 ring-white/10";
}

function OrganismDescription({
  text,
  light,
}: {
  text: string;
  light: boolean;
}) {
  const { t } = useTranslation("admin:data");
  const [expanded, setExpanded] = useState(false);
  const long = text.length > DESCRIPTION_PREVIEW_CHARS;
  const preview = text.slice(0, DESCRIPTION_PREVIEW_CHARS).trim();
  // Catalog descriptions are data; ellipsis is typographic.
  // eslint-disable-next-line i18next/no-literal-string
  const shown = !long || expanded ? text : `${preview}…`;
  return (
    <div
      className={`mt-1.5 text-xs leading-relaxed ${
        light ? "text-gray-600" : "text-gray-300"
      }`}
    >
      <p>{shown}</p>
      {long ? (
        <button
          type="button"
          className={`mt-0.5 inline-flex items-center gap-0.5 ${
            light
              ? "text-primary-600 hover:text-primary-700"
              : "text-sky-300 hover:text-sky-200"
          }`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? (
            <>
              {t("Show less")}
              <ChevronUpIcon className="h-3.5 w-3.5" aria-hidden />
            </>
          ) : (
            <>
              {t("Show more")}
              <ChevronDownIcon className="h-3.5 w-3.5" aria-hidden />
            </>
          )}
        </button>
      ) : null}
    </div>
  );
}

export function OrganismPreviewRow({
  row,
  listEl,
  light,
  hasTaxonTable,
  context = "catalog",
}: {
  row: OrganismCatalogRow;
  listEl: HTMLDivElement | null;
  light: boolean;
  hasTaxonTable?: boolean;
  context?: "catalog" | "review";
}) {
  const { t } = useTranslation("admin:data");
  const photoStatus = useInaturalistTaxonPhoto(row.inat_taxon_id, false);
  const confidenceLabel =
    row.confidence === "high" ? t("Resolved") : t("Unclassified");
  const review = context === "review";
  const ancestors = row.ancestor_names.filter(
    (name) => name && (!review || name !== row.scientific_name)
  );
  const redundantDescription =
    review &&
    [row.value, row.common_name, row.scientific_name].includes(row.description);
  const extraNames = row.common_names.filter(
    (name) => name && name !== row.common_name
  );
  const readyPhoto = photoStatus.status === "ready" ? photoStatus.photo : null;
  const attribution = compactInaturalistAttribution(readyPhoto?.attribution);
  const notInDataTable = row.in_data_table === false;
  const missingFromTaxonTable =
    Boolean(hasTaxonTable) && !notInDataTable && row.in_taxon_table === false;
  const hasProjectSuppliedInfo =
    row.confidence !== "high" &&
    Boolean(
      row.supplied_common_name ||
        row.supplied_scientific_name ||
        row.common_name ||
        row.scientific_name ||
        row.description
    );
  const suppliedDiffers =
    row.confidence === "high" &&
    ((row.supplied_scientific_name &&
      row.scientific_name &&
      row.supplied_scientific_name.toLowerCase() !==
        row.scientific_name.toLowerCase()) ||
      (row.supplied_common_name &&
        row.common_name &&
        row.supplied_common_name.toLowerCase() !==
          row.common_name.toLowerCase()));
  const suppliedLabel = suppliedDiffers
    ? [row.supplied_common_name, row.supplied_scientific_name]
        .filter((part): part is string => Boolean(part))
        .join(" · ")
    : null;

  return (
    <article
      data-organism-value={row.value}
      data-inat-taxon-id={row.inat_taxon_id || undefined}
      className={`flex items-stretch gap-3 border-t px-3 py-2.5 first:border-t-0 ${
        light ? "border-gray-100" : "border-white/5"
      }`}
    >
      <INaturalistThumbnail
        sourceId={row.inat_taxon_id}
        size="lg"
        tone={light ? "light" : "dark"}
        showAttribution={!review}
        root={listEl}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {/* eslint-disable-next-line i18next/no-literal-string -- observation value */}
          <h3
            className={`font-mono text-sm ${
              light ? "font-semibold text-gray-900" : "text-gray-100"
            }`}
          >
            {row.value}
          </h3>
          {row.common_name ? (
            <span
              className={`text-sm ${
                light ? "font-medium text-gray-900" : "text-white"
              }`}
            >
              {row.common_name}
            </span>
          ) : null}
          <span
            className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${confidenceBadgeClass(
              row.confidence,
              light
            )}`}
          >
            {confidenceLabel}
          </span>
          {hasProjectSuppliedInfo ? (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                light
                  ? "bg-blue-50 text-blue-700 ring-1 ring-blue-600/20"
                  : "bg-sky-500/15 text-sky-200 ring-1 ring-sky-400/30"
              }`}
            >
              {t("Project-supplied")}
            </span>
          ) : null}
          {missingFromTaxonTable ? (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                light
                  ? "bg-amber-50 text-amber-800 ring-1 ring-amber-600/20"
                  : "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/30"
              }`}
            >
              {t("Missing from Taxonomic Table")}
            </span>
          ) : null}
          {notInDataTable ? (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                light
                  ? "bg-gray-100 text-gray-600 ring-1 ring-gray-500/15"
                  : "bg-white/10 text-gray-300 ring-1 ring-white/10"
              }`}
            >
              {t("Not in Data Table")}
            </span>
          ) : !review && row.occurrence_count != null ? (
            <span
              className={`text-[11px] tabular-nums ${
                light ? "text-gray-500" : "text-gray-400"
              }`}
            >
              {t("{{n}} rows", {
                n: row.occurrence_count.toLocaleString(),
              })}
            </span>
          ) : null}
        </div>
        {row.scientific_name ? (
          <p
            className={`text-sm italic ${
              light ? "text-gray-700" : "text-sky-200/90"
            }`}
          >
            {row.scientific_name}
          </p>
        ) : null}
        {suppliedLabel ? (
          <p
            className={`text-xs ${
              light ? "text-gray-500" : "text-gray-400"
            }`}
          >
            {t("From Taxonomic Table · {{name}}", { name: suppliedLabel })}
          </p>
        ) : null}
        {extraNames.length > 0 ? (
          <p
            className={`truncate text-xs ${
              light ? "text-gray-500" : "text-gray-400"
            }`}
            title={extraNames.join(" · ")}
          >
            {extraNames.join(" · ")}
          </p>
        ) : null}
        {ancestors.length > 0 ? (
          <p
            className={`mt-0.5 truncate text-xs ${
              light ? "text-gray-500" : "text-gray-400"
            }`}
          >
            {ancestors.join(" · ")}
          </p>
        ) : null}
        <div
          className={`mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] ${
            light ? "text-gray-500" : "text-gray-400"
          }`}
        >
          {row.inat_taxon_id ? (
            <a
              href={`https://www.inaturalist.org/taxa/${row.inat_taxon_id}`}
              target="_blank"
              rel="noreferrer"
              className={
                light
                  ? "text-primary-600 hover:text-primary-700"
                  : "text-sky-300 hover:text-sky-200"
              }
            >
              {t("iNaturalist {{id}}", { id: row.inat_taxon_id })}
            </a>
          ) : null}
          {row.worms_aphia_id ? (
            <a
              href={`https://www.marinespecies.org/aphia.php?p=taxdetails&id=${row.worms_aphia_id}`}
              target="_blank"
              rel="noreferrer"
              className={
                light
                  ? "text-primary-600 hover:text-primary-700"
                  : "text-sky-300 hover:text-sky-200"
              }
            >
              {t("WoRMS {{id}}", { id: row.worms_aphia_id })}
            </a>
          ) : null}
        </div>
        {attribution && readyPhoto ? (
          <INaturalistPhotoCredit
            attribution={attribution}
            licenseCode={readyPhoto.licenseCode}
            photoId={readyPhoto.photoId}
            className={`mt-1 ${light ? "text-gray-500" : "text-sky-300/80"}`}
          />
        ) : null}
        {row.description && !redundantDescription ? (
          <OrganismDescription text={row.description} light={light} />
        ) : null}
      </div>
    </article>
  );
}

export default function OrganismPreviewList({
  rows,
  loading,
  error,
  emptyLabel,
  tone = "dark",
  listClassName,
  hasTaxonTable,
  preferUsedDefault,
}: {
  rows: OrganismCatalogRow[];
  loading?: boolean;
  error?: string | null;
  emptyLabel?: string;
  tone?: "light" | "dark";
  listClassName?: string;
  hasTaxonTable?: boolean;
  preferUsedDefault?: boolean;
}) {
  const light = tone === "light";
  const { t } = useTranslation("admin:data");
  const [query, setQuery] = useState("");
  const usedCount = useMemo(
    () => rows.filter((row) => row.in_data_table !== false).length,
    [rows]
  );
  const extraCount = rows.length - usedCount;
  const hasExtraRows = extraCount > 0;
  const missingCount = useMemo(
    () =>
      hasTaxonTable
        ? rows.filter(
            (row) => row.in_data_table !== false && row.in_taxon_table === false
          ).length
        : 0,
    [rows, hasTaxonTable]
  );
  const resolvedCount = useMemo(
    () => rows.filter((row) => row.confidence === "high").length,
    [rows]
  );
  const unresolvedCount = rows.length - resolvedCount;

  const defaultFilter: OrganismPreviewFilter =
    preferUsedDefault && hasExtraRows ? "used" : "all";
  const [activeFilter, setActiveFilter] = useState<OrganismPreviewFilter>(
    defaultFilter
  );
  const [userPickedFilter, setUserPickedFilter] = useState(false);

  const filters = useMemo(() => {
    const list: Array<{
      id: OrganismPreviewFilter;
      label: string;
      count: number;
    }> = [];
    if (hasExtraRows) {
      list.push({
        id: "used",
        label: t("Used in this Data Table"),
        count: usedCount,
      });
      list.push({
        id: "all",
        label: t("All catalog"),
        count: rows.length,
      });
    } else {
      list.push({
        id: "all",
        label: t("All"),
        count: rows.length,
      });
    }
    list.push({
      id: "high",
      label: t("Resolved"),
      count: resolvedCount,
    });
    list.push({
      id: "unresolved",
      label: t("Unclassified"),
      count: unresolvedCount,
    });
    if (hasTaxonTable && missingCount > 0) {
      list.push({
        id: "missingFromTaxonTable",
        label: t("Missing from Taxonomic Table"),
        count: missingCount,
      });
    }
    if (hasExtraRows) {
      list.push({
        id: "notInDataTable",
        label: t("Not used in this Data Table"),
        count: extraCount,
      });
    }
    return list;
  }, [
    hasExtraRows,
    hasTaxonTable,
    usedCount,
    rows.length,
    resolvedCount,
    unresolvedCount,
    missingCount,
    extraCount,
    t,
  ]);

  useEffect(() => {
    if (!userPickedFilter) {
      setActiveFilter(defaultFilter);
      return;
    }
    if (!filters.some((f) => f.id === activeFilter)) {
      setActiveFilter(defaultFilter);
      setUserPickedFilter(false);
    }
  }, [defaultFilter, filters, activeFilter, userPickedFilter]);

  const filtered = useMemo(
    () => filterOrganismPreviewRows(rows, query, activeFilter),
    [rows, query, activeFilter]
  );
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);

  if (loading) {
    return (
      <div
        className={`flex flex-1 flex-col items-center justify-center gap-2 py-12 text-sm ${
          light ? "text-gray-500" : "text-gray-300"
        }`}
      >
        <Spinner color={light ? undefined : "white"} />
        {t("Loading catalog…")}
      </div>
    );
  }

  if (error) {
    return (
      <p
        className={`rounded-md border px-3 py-2 text-sm ${
          light
            ? "border-red-200 bg-red-50 text-red-800"
            : "border-red-400/30 bg-red-500/10 text-red-100"
        }`}
      >
        {error}
      </p>
    );
  }

  if (rows.length === 0) {
    return (
      <p
        className={`py-8 text-center text-sm italic ${
          light ? "text-gray-500" : "text-gray-400"
        }`}
      >
        {emptyLabel || t("Choose an identity column to preview values.")}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2">
        <label className="min-w-0 w-full">
          <span className="sr-only">{t("Filter catalog")}</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Filter by name, code, taxon…")}
            className={
              light
                ? "w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                : "w-full rounded-md border border-white/10 bg-gray-900/40 px-2.5 py-1.5 text-sm text-gray-100 placeholder:text-gray-500 focus:border-sky-400/50 focus:outline-none focus:ring-1 focus:ring-sky-400/40"
            }
          />
        </label>
        <div className="flex flex-wrap gap-1">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveFilter(item.id);
                setUserPickedFilter(true);
              }}
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                activeFilter === item.id
                  ? light
                    ? "bg-primary-50 text-primary-700 ring-1 ring-primary-600/20"
                    : "bg-white/15 text-white"
                  : light
                    ? "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                    : "text-gray-400 hover:bg-white/5 hover:text-gray-200"
              }`}
            >
              {t("{{label}} ({{count}})", {
                label: item.label,
                count: item.count,
              })}
            </button>
          ))}
        </div>
      </div>
      <p
        className={`mt-2 text-xs ${light ? "text-gray-500" : "text-gray-400"}`}
      >
        {t("Showing {{shown}} of {{total}}", {
          shown: filtered.length,
          total: rows.length,
        })}
      </p>
      <div
        ref={setListEl}
        className={`mt-2 min-h-0 flex-1 overflow-auto rounded-md border ${
          light
            ? "border-gray-200 bg-white"
            : "border-white/10 bg-black/20"
        } ${listClassName || ""}`}
      >
        {filtered.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm italic text-gray-500">
            {t("No values match this filter.")}
          </p>
        ) : (
          filtered.map((item) => (
            <OrganismPreviewRow
              key={item.value}
              row={item}
              listEl={listEl}
              light={light}
              hasTaxonTable={hasTaxonTable}
            />
          ))
        )}
      </div>
    </div>
  );
}
