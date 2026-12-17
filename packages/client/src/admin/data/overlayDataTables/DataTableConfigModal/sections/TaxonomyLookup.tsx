import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircledIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExclamationTriangleIcon,
  FileTextIcon,
  InfoCircledIcon,
  UploadIcon,
} from "@radix-ui/react-icons";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
  ORGANISM_COLUMN_ROLES,
  OrganismCatalogRow,
  OrganismColumnRole,
  OrganismRoles,
  isOrganismInfo,
  rolesForColumn,
} from "@seasketch/geostats-types";
import { useTranslation } from "react-i18next";
import Badge from "../../../../../components/Badge";
import Spinner from "../../../../../components/Spinner";
import { buildDataTableQuerySearchParams } from "../../../../../dataLayers/dataTableQueryApi";
import {
  withHostedAuthParams,
  withHostedDownloadAuth,
} from "../../../../../dataLayers/tilesAuth";
import { OverlayDataTableDetailsFragment } from "../../../../../generated/graphql";
import OrganismPreviewList from "../../OrganismPreviewList";
import {
  OrganismEditorFormState,
  classTableJoinColumnName,
  computeTaxonTableMatchDiagnostics,
  configFromForm,
  distinctValuesFromColumnStats,
  formStateFromOrganism,
  isOrganismPreviewPayload,
  joinOrganismCatalogRows,
  organismFormIsDirty,
  parseCsvRecords,
  parseDistinctOrganismGroups,
  readCsvRecords,
  rolesForSourceAndJoinTables,
  suggestValueKindForColumn,
  toggleOrganismRole,
} from "../../dataTableOrganismForm";
import Callout from "../components/Callout";
import {
  dangerButtonClassName,
  helpTextClassName,
  labelClassName,
  primaryButtonClassName,
  secondaryButtonClassName,
  selectClassName,
} from "../components/fieldStyles";
import { DataTableV2Draft } from "../draftState";
import { formatCount } from "../previewInsights";
import TaxonConflictInspector from "./TaxonConflictInspector";

export interface TaxonTableDraftState {
  form: OrganismEditorFormState;
  stagedFile: File | null;
  classHeaders: string[];
  classRows: Array<Record<string, string>>;
  loadedSavedCsvUrl: string | null;
  removedExistingCsv: boolean;
  columnsOpen: boolean;
}

export function buildInitialOrganismForm(
  organism: unknown,
  subjectColumn: string,
  observationColumns: string[]
): OrganismEditorFormState {
  if (isOrganismInfo(organism) && organism.column === subjectColumn) {
    return formStateFromOrganism(organism);
  }
  const valueKind = suggestValueKindForColumn(subjectColumn);
  const existingRoles = isOrganismInfo(organism) ? organism.roles : undefined;
  return {
    column: subjectColumn,
    valueKind,
    roles: rolesForSourceAndJoinTables(
      observationColumns,
      [],
      subjectColumn,
      valueKind,
      existingRoles
    ),
    classJoinColumn: "",
  };
}

export function buildInitialTaxonDraftState(
  organism: unknown,
  subjectColumn: string,
  observationColumns: string[]
): TaxonTableDraftState {
  return {
    form: buildInitialOrganismForm(organism, subjectColumn, observationColumns),
    stagedFile: null,
    classHeaders: [],
    classRows: [],
    loadedSavedCsvUrl: null,
    removedExistingCsv: false,
    columnsOpen: false,
  };
}

function roleLabel(role: OrganismColumnRole, t: (key: string) => string) {
  switch (role) {
    case "code":
      return t("Code");
    case "scientificName":
      return t("Scientific name");
    case "genus":
      return t("Genus");
    case "species":
      return t("Species");
    case "commonName":
      return t("Common name");
    case "wormsAphiaId":
      return t("WoRMS ID");
    case "description":
      return t("Description");
    default:
      return role;
  }
}

export function ColumnRolesDetails({
  title,
  columns,
  roles,
  open,
  onOpenChange,
  badgeForColumn,
  onToggleRole,
}: {
  title: string;
  columns: string[];
  roles: OrganismRoles;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  badgeForColumn: (column: string) => string | null;
  onToggleRole: (column: string, role: OrganismColumnRole) => void;
}) {
  const { t } = useTranslation("admin:data");
  if (columns.length === 0) return null;

  const assignedCount = columns.filter(
    (col) => rolesForColumn(roles, col).length > 0
  ).length;

  return (
    <div className="rounded-md border border-gray-200 bg-white">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium text-gray-800 hover:bg-gray-50"
      >
        <span className="flex items-center gap-1.5">
          <ChevronRightIcon
            className={`h-4 w-4 shrink-0 text-gray-500 transition-transform ${
              open ? "rotate-90" : ""
            }`}
            aria-hidden
          />
          <span>{title}</span>
        </span>
        <span className="text-xs font-normal text-gray-500">
          {assignedCount > 0
            ? t("{{assigned}} of {{total}} assigned", {
                assigned: assignedCount,
                total: columns.length,
              })
            : t("{{total}} columns", { total: columns.length })}
        </span>
      </button>
      {open && (
        <div className="max-h-60 overflow-y-auto border-t border-gray-200">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-gray-50 text-gray-600">
              <tr>
                <th className="px-3 py-1.5 font-medium">{t("Column")}</th>
                <th className="px-3 py-1.5 font-medium">{t("Roles")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {columns.map((column) => {
                const assigned = rolesForColumn(roles, column);
                const badge = badgeForColumn(column);
                return (
                  <tr key={column}>
                    <td className="px-3 py-1.5 align-top font-mono text-gray-900">
                      {column}
                      {badge ? (
                        <span className="ml-1.5 rounded bg-primary-50 px-1.5 py-0.5 font-sans text-[10px] font-medium uppercase tracking-wide text-primary-700">
                          {badge}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex flex-wrap gap-1">
                        {ORGANISM_COLUMN_ROLES.map((role) => {
                          const on = assigned.includes(role);
                          return (
                            <button
                              key={role}
                              type="button"
                              onClick={() => onToggleRole(column, role)}
                              className={`rounded-full px-2 py-0.5 transition-colors ${
                                on
                                  ? "bg-primary-100 text-primary-800 ring-1 ring-primary-500/40"
                                  : "bg-gray-100 text-gray-600 hover:bg-gray-200 hover:text-gray-900"
                              }`}
                            >
                              {roleLabel(role, t)}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Taxonomic enrichment workflow for a v2 data table:
 * - Taxonomic Table CSV card with prominent filename, Download/Replace/Remove,
 *   collapsible Column assignments (forced open on upload), and live matching
 *   diagnostics inside the card.
 * - Independent Taxonomic classification step with inline progress bar,
 *   immediate in-place catalog refresh, and no observation table recompile.
 */
export default function TaxonomyLookup({
  table,
  columnStats,
  observationColumns,
  taxonState,
  setTaxonState,
  accessToken,
  draft,
  preview,
  classifyBusy,
  classifyRefreshing,
  classifyProgressLabel,
  classifyProgressPercent,
  classifyError,
  canCancelClassify,
  cancellingClassify,
  classifyCompletedEpoch,
  onClassifyTaxa,
  onCancelClassify,
  onClearTaxonomy,
  onDirtyChange,
}: {
  table: OverlayDataTableDetailsFragment;
  columnStats?: DataTablesColumnStats;
  observationColumns: string[];
  taxonState: TaxonTableDraftState;
  setTaxonState: React.Dispatch<React.SetStateAction<TaxonTableDraftState>>;
  accessToken?: string | null;
  draft: DataTableV2Draft;
  preview: AuthoringCoverageSummary | null;
  classifyBusy: boolean;
  classifyRefreshing: boolean;
  classifyProgressLabel: string | null;
  classifyProgressPercent: number | null;
  classifyError: string | null;
  canCancelClassify: boolean;
  cancellingClassify: boolean;
  classifyCompletedEpoch: number;
  onClassifyTaxa: (args: {
    organismConfig: DataTableOrganismConfig;
    classFile: File | null;
    keepExistingTaxonSource: boolean;
  }) => Promise<void>;
  onCancelClassify: () => Promise<void>;
  onClearTaxonomy: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = useTranslation("admin:data");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const subjectColumn = draft.subjectColumn || "";
  const existing = isOrganismInfo(table.organism) ? table.organism : null;
  const {
    form,
    stagedFile,
    classHeaders,
    classRows,
    loadedSavedCsvUrl,
    removedExistingCsv,
    columnsOpen,
  } = taxonState;

  const [dragActive, setDragActive] = useState(false);
  const [classFileError, setClassFileError] = useState<string | null>(null);
  const [loadingSavedCsv, setLoadingSavedCsv] = useState(false);
  const [savedRows, setSavedRows] = useState<OrganismCatalogRow[]>([]);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [savedLoading, setSavedLoading] = useState(false);
  const [distinctValues, setDistinctValues] = useState<
    Array<{ value: string; occurrenceCount: number }>
  >([]);
  const [distinctError, setDistinctError] = useState<string | null>(null);
  const [distinctLoading, setDistinctLoading] = useState(false);
  const [previewEpoch, setPreviewEpoch] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [showMissingDetails, setShowMissingDetails] = useState(false);
  const [showExtraDetails, setShowExtraDetails] = useState(false);
  const [showConflictDetails, setShowConflictDetails] = useState(false);

  const hasSavedTaxonSource = Boolean(
    table.taxonSourceRemote || table.taxonSourceCsvUrl
  );
  const hasActiveTaxonCsv = Boolean(
    stagedFile || (hasSavedTaxonSource && !removedExistingCsv)
  );
  const activeFilename =
    stagedFile?.name ||
    table.taxonSourceFilename ||
    (hasSavedTaxonSource && !removedExistingCsv
      ? t("Taxonomic Table CSV")
      : null);

  const savedCsvDownloadHref = useMemo(() => {
    if (!table.taxonSourceCsvUrl) return null;
    return (
      withHostedDownloadAuth(table.taxonSourceCsvUrl, accessToken) ||
      table.taxonSourceCsvUrl
    );
  }, [table.taxonSourceCsvUrl, accessToken]);

  // Fetch & parse an already-uploaded Taxonomic Table CSV so admins can
  // inspect/edit column assignments and see live matching diagnostics on
  // subsequent visits.
  useEffect(() => {
    if (
      stagedFile ||
      removedExistingCsv ||
      !table.taxonSourceCsvUrl ||
      loadedSavedCsvUrl === table.taxonSourceCsvUrl
    ) {
      setLoadingSavedCsv(false);
      return;
    }
    let cancelled = false;
    setLoadingSavedCsv(true);
    setClassFileError(null);
    const authorized = withHostedAuthParams(table.taxonSourceCsvUrl, {
      accessToken: accessToken ?? undefined,
    });
    fetch(authorized, {
      cache: "no-store",
      // eslint-disable-next-line i18next/no-literal-string
      headers: { accept: "text/csv,text/plain,*/*" },
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            (await response.text()) ||
              t("Could not load the saved Taxonomic Table CSV.")
          );
        }
        return response.text();
      })
      .then((text) => {
        if (cancelled) return;
        const parsed = parseCsvRecords(text);
        setTaxonState((prev) => {
          if (prev.stagedFile || prev.removedExistingCsv) return prev;
          // Preserve existing saved roles/joinColumn so loading the saved CSV
          // never spuriously marks the form dirty.
          const keepSaved = Boolean(
            existing && existing.column === subjectColumn
          );
          const nextRoles = keepSaved
            ? prev.form.roles
            : rolesForSourceAndJoinTables(
                observationColumns,
                parsed.headers,
                prev.form.column,
                prev.form.valueKind,
                prev.form.roles
              );
          const nextJoin =
            prev.form.classJoinColumn &&
            parsed.headers.includes(prev.form.classJoinColumn)
              ? prev.form.classJoinColumn
              : keepSaved
                ? prev.form.classJoinColumn
                : classTableJoinColumnName(
                    prev.form.column,
                    nextRoles,
                    parsed.headers
                  ) || "";
          return {
            ...prev,
            classHeaders: parsed.headers,
            classRows: parsed.rows,
            loadedSavedCsvUrl: table.taxonSourceCsvUrl ?? null,
            form:
              nextRoles === prev.form.roles &&
              nextJoin === prev.form.classJoinColumn
                ? prev.form
                : { ...prev.form, roles: nextRoles, classJoinColumn: nextJoin },
          };
        });
      })
      .catch((error: Error) => {
        if (!cancelled) {
          setClassFileError(error.message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSavedCsv(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    stagedFile,
    removedExistingCsv,
    table.taxonSourceCsvUrl,
    loadedSavedCsvUrl,
    accessToken,
    existing,
    subjectColumn,
    observationColumns,
    setTaxonState,
    t,
  ]);

  // Bump previewEpoch whenever classification finishes or taxonProductRevision
  // advances so organism-preview.json reloads immediately in place.
  const lastCompletedEpochRef = useRef(classifyCompletedEpoch);
  useEffect(() => {
    if (classifyCompletedEpoch === lastCompletedEpochRef.current) return;
    lastCompletedEpochRef.current = classifyCompletedEpoch;
    setPreviewEpoch((value) => value + 1);
  }, [classifyCompletedEpoch]);

  const joinColumn =
    form.classJoinColumn &&
    (classHeaders.length === 0 || classHeaders.includes(form.classJoinColumn))
      ? form.classJoinColumn
      : "";

  const config = useMemo(
    () =>
      configFromForm(form, {
        classHeaders: hasActiveTaxonCsv ? classHeaders : [],
        preserveClassJoinColumn:
          hasActiveTaxonCsv && classHeaders.length === 0,
      }),
    [form, hasActiveTaxonCsv, classHeaders]
  );

  const dirty =
    organismFormIsDirty(form, existing, Boolean(stagedFile)) ||
    removedExistingCsv;

  const baselineForm = useMemo(
    () => buildInitialOrganismForm(existing, subjectColumn, observationColumns),
    [existing, subjectColumn, observationColumns]
  );

  const hasUnsavedTaxonomyEdits = useMemo(() => {
    if (stagedFile || removedExistingCsv) return true;
    if (existing) {
      return organismFormIsDirty(form, existing, false);
    }
    return (
      form.valueKind !== baselineForm.valueKind ||
      form.classJoinColumn !== baselineForm.classJoinColumn ||
      JSON.stringify(form.roles) !== JSON.stringify(baselineForm.roles)
    );
  }, [stagedFile, removedExistingCsv, existing, form, baselineForm]);

  useEffect(() => {
    onDirtyChange?.(hasUnsavedTaxonomyEdits);
  }, [hasUnsavedTaxonomyEdits, onDirtyChange]);

  // Load saved organism-preview.json whenever the table has a classified
  // catalog and the form is not showing un-classified local edits.
  useEffect(() => {
    const previewUrl = table.organismPreviewUrl;
    if (!existing || !previewUrl) {
      setSavedRows([]);
      setSavedError(null);
      setSavedLoading(false);
      return;
    }
    if (dirty && !classifyBusy && !classifyRefreshing) {
      return;
    }
    let cancelled = false;
    const load = (showSpinner: boolean) => {
      if (showSpinner) setSavedLoading(true);
      const authorized = withHostedAuthParams(previewUrl, {
        accessToken: accessToken ?? undefined,
      });
      return fetch(authorized, {
        cache: "no-store",
        // eslint-disable-next-line i18next/no-literal-string
        headers: { accept: "application/json" },
      })
        .then(async (response) => {
          if (!response.ok) {
            throw new Error(
              (await response.text()) ||
                t("Could not load the organism catalog.")
            );
          }
          return response.json();
        })
        .then((payload: unknown) => {
          if (cancelled) return;
          if (!isOrganismPreviewPayload(payload)) {
            throw new Error(t("Organism catalog preview is not valid JSON."));
          }
          setSavedRows(payload.rows);
          setSavedError(null);
        })
        .catch((error: Error) => {
          if (!cancelled && showSpinner) {
            setSavedRows([]);
            setSavedError(error.message);
          }
        })
        .finally(() => {
          if (!cancelled && showSpinner) setSavedLoading(false);
        });
    };
    void load(!classifyBusy);
    return () => {
      cancelled = true;
    };
  }, [
    dirty,
    classifyBusy,
    classifyRefreshing,
    existing,
    table.organismPreviewUrl,
    table.taxonProductRevision,
    accessToken,
    t,
    previewEpoch,
  ]);

  // Load distinct values of the subject column for local pre-classification
  // joins and live Taxonomic Table matching diagnostics.
  useEffect(() => {
    if (!subjectColumn) {
      setDistinctValues([]);
      setDistinctError(null);
      setDistinctLoading(false);
      return;
    }
    const fromStats = distinctValuesFromColumnStats(columnStats, subjectColumn);
    if (fromStats) {
      setDistinctValues(fromStats);
      setDistinctError(null);
      setDistinctLoading(false);
      return;
    }
    if (!table.queryUrl) {
      setDistinctValues([]);
      setDistinctError(null);
      setDistinctLoading(false);
      return;
    }
    let cancelled = false;
    setDistinctLoading(true);
    const params = buildDataTableQuerySearchParams({
      groupBy: subjectColumn,
      op: "count",
    });
    params.set("f", "json");
    const url = new URL(table.queryUrl, window.location.origin);
    params.forEach((value, key) => {
      url.searchParams.set(key, value);
    });
    const authorized = withHostedAuthParams(url.toString(), {
      accessToken: accessToken ?? undefined,
    });
    fetch(authorized, {
      cache: "no-store",
      // eslint-disable-next-line i18next/no-literal-string
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            (await response.text()) ||
              t("Could not load distinct values for this column.")
          );
        }
        return response.json();
      })
      .then((payload: unknown) => {
        if (cancelled) return;
        setDistinctValues(parseDistinctOrganismGroups(payload, subjectColumn));
        setDistinctError(null);
      })
      .catch((error: Error) => {
        if (!cancelled) {
          setDistinctValues([]);
          setDistinctError(error.message);
        }
      })
      .finally(() => {
        if (!cancelled) setDistinctLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subjectColumn, columnStats, table.queryUrl, accessToken, t]);

  const applyClassFile = useCallback(
    async (file: File | null) => {
      setClassFileError(null);
      if (!file) {
        setTaxonState((prev) => ({
          ...prev,
          stagedFile: null,
          classHeaders: [],
          classRows: [],
          loadedSavedCsvUrl: null,
          removedExistingCsv: hasSavedTaxonSource,
          columnsOpen: false,
          form: {
            ...prev.form,
            classJoinColumn: "",
            roles: rolesForSourceAndJoinTables(
              observationColumns,
              [],
              prev.form.column,
              prev.form.valueKind,
              prev.form.roles
            ),
          },
        }));
        return;
      }
      try {
        const parsed = await readCsvRecords(file);
        if (parsed.headers.length === 0) {
          setClassFileError(t("Could not read column names from that CSV."));
          return;
        }
        setTaxonState((prev) => {
          const roles = rolesForSourceAndJoinTables(
            observationColumns,
            parsed.headers,
            prev.form.column,
            prev.form.valueKind,
            prev.form.roles
          );
          const nextJoin = parsed.headers.includes(prev.form.classJoinColumn)
            ? prev.form.classJoinColumn
            : classTableJoinColumnName(prev.form.column, roles, parsed.headers) ||
              "";
          return {
            ...prev,
            stagedFile: file,
            classHeaders: parsed.headers,
            classRows: parsed.rows,
            loadedSavedCsvUrl: null,
            removedExistingCsv: false,
            // Force Column assignments open when a Taxonomic Table CSV is uploaded
            columnsOpen: true,
            form: {
              ...prev.form,
              roles,
              classJoinColumn: nextJoin,
            },
          };
        });
      } catch (error) {
        setClassFileError(
          error instanceof Error
            ? error.message
            : t("Could not read that file.")
        );
      }
    },
    [hasSavedTaxonSource, observationColumns, setTaxonState, t]
  );

  const handleCancelReplacement = useCallback(() => {
    setClassFileError(null);
    setTaxonState((prev) => ({
      ...prev,
      stagedFile: null,
      classHeaders: [],
      classRows: [],
      loadedSavedCsvUrl: null,
      removedExistingCsv: false,
      columnsOpen: false,
      form:
        existing && existing.column === subjectColumn
          ? formStateFromOrganism(existing)
          : prev.form,
    }));
  }, [existing, subjectColumn, setTaxonState]);

  const handleClassifyClick = async () => {
    if (!config || classifyBusy || classifyRefreshing) return;
    setTaxonState((prev) => ({ ...prev, columnsOpen: false }));
    await onClassifyTaxa({
      organismConfig: config,
      classFile: stagedFile,
      keepExistingTaxonSource: !removedExistingCsv,
    });
  };

  const handleClearClick = async () => {
    setClearing(true);
    try {
      await onClearTaxonomy();
      setConfirmClear(false);
      setSavedRows([]);
      setTaxonState(
        buildInitialTaxonDraftState(null, subjectColumn, observationColumns)
      );
    } finally {
      setClearing(false);
    }
  };

  const matchDiagnostics = useMemo(() => {
    if (
      !hasActiveTaxonCsv ||
      !joinColumn ||
      classRows.length === 0 ||
      distinctValues.length === 0
    ) {
      return null;
    }
    return computeTaxonTableMatchDiagnostics({
      distinctValues,
      classRows,
      joinColumn,
      roles: form.roles,
    });
  }, [hasActiveTaxonCsv, joinColumn, classRows, distinctValues, form.roles]);

  const joinRows = useMemo(() => {
    if (!config || distinctValues.length === 0) return [];
    return joinOrganismCatalogRows({
      values: distinctValues,
      classRows: hasActiveTaxonCsv ? classRows : [],
      config,
      includeExtraClassRows: hasActiveTaxonCsv,
    });
  }, [config, distinctValues, hasActiveTaxonCsv, classRows]);

  const useSaved =
    Boolean(existing && table.organismPreviewUrl) &&
    (!dirty || classifyBusy || classifyRefreshing);
  const previewRows = useSaved ? savedRows : joinRows;
  const previewLoading =
    (!useSaved && distinctLoading) ||
    (useSaved && (savedLoading || classifyRefreshing) && !classifyBusy);
  const previewError = useSaved ? savedError || distinctError : distinctError;

  const hasExisting = Boolean(existing || hasSavedTaxonSource);
  const legacyUnknown =
    !matchDiagnostics && hasActiveTaxonCsv
      ? preview?.funnel.unknownSubjects
      : null;

  const assignedCsvColumnCount = useMemo(
    () =>
      classHeaders.filter((col) => rolesForColumn(form.roles, col).length > 0)
        .length,
    [classHeaders, form.roles]
  );

  const classifyButtonDisabled =
    !config ||
    classifyBusy ||
    classifyRefreshing ||
    clearing ||
    !subjectColumn ||
    (hasActiveTaxonCsv && classHeaders.length > 0 && !joinColumn);

  const catalogCount =
    existing && typeof existing.catalogCount === "number"
      ? existing.catalogCount
      : null;
  const catalogClassifiedCount =
    existing && typeof existing.catalogClassifiedCount === "number"
      ? existing.catalogClassifiedCount
      : null;

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0] || null;
          if (file) void applyClassFile(file);
          event.target.value = "";
        }}
      />

      {/* Taxonomic Table CSV card */}
      {!hasActiveTaxonCsv ? (
        <div
          className={`rounded-lg border p-4 transition-colors ${
            dragActive
              ? "border-primary-400 bg-primary-50/50"
              : "border-gray-200 bg-gray-50/70"
          }`}
          onDragOver={(event) => {
            event.preventDefault();
            if (!classifyBusy) setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragActive(false);
            if (classifyBusy) return;
            const file = event.dataTransfer.files[0];
            if (file) void applyClassFile(file);
          }}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <h4 className="text-sm font-medium text-gray-900">
                {t("Taxonomic Table")}
              </h4>
              <p className="text-sm text-gray-600">
                {t(
                  "Does this project have a Class Table that describes taxonomic codes in detail? Upload it in order to provide scientific or common names, as well as descriptions."
                )}
              </p>
              <p className="text-xs text-gray-500">
                {t(
                  "Optional. You can skip this if your Data Table already contains scientific names, common names, or WoRMS IDs."
                )}
              </p>
            </div>
            <div className="shrink-0">
              <button
                type="button"
                className={secondaryButtonClassName}
                disabled={classifyBusy || clearing}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon className="h-4 w-4 text-gray-600" aria-hidden />
                <span>{t("Upload Taxonomic Table CSV...")}</span>
              </button>
            </div>
          </div>
          {removedExistingCsv && hasSavedTaxonSource ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-2.5 text-xs text-amber-800">
              <span>
                {t(
                  "Previous Taxonomic Table will be removed when you click Classify taxa."
                )}
              </span>
              <button
                type="button"
                className="font-medium text-primary-700 hover:text-primary-800"
                onClick={handleCancelReplacement}
              >
                {t("Undo")}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          className={`overflow-hidden rounded-lg border bg-white transition-colors ${
            dragActive ? "border-primary-400 ring-1 ring-primary-400" : "border-gray-200"
          }`}
          onDragOver={(event) => {
            event.preventDefault();
            if (!classifyBusy) setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragActive(false);
            if (classifyBusy) return;
            const file = event.dataTransfer.files[0];
            if (file) void applyClassFile(file);
          }}
        >
          {/* File header */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-md border border-emerald-200 bg-emerald-50 text-emerald-700">
                <FileTextIcon className="h-4 w-4" aria-hidden />
                {/* eslint-disable-next-line i18next/no-literal-string */}
                <span className="text-[9px] font-bold leading-none tracking-wider">
                  CSV
                </span>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="truncate text-sm font-medium text-gray-900"
                    title={activeFilename || undefined}
                  >
                    {activeFilename}
                  </span>
                  {stagedFile ? (
                    <Badge variant="warning">{t("New file — not classified yet")}</Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs text-gray-500">
                  {loadingSavedCsv
                    ? t("Loading Taxonomic Table…")
                    : classHeaders.length > 0
                      ? t("{{rows}} rows · {{cols}} columns", {
                          rows: formatCount(classRows.length),
                          cols: formatCount(classHeaders.length),
                        })
                      : t(
                          "Taxonomic Table attached · Upload the CSV again to inspect or edit column assignments."
                        )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!stagedFile && savedCsvDownloadHref ? (
                <a
                  href={savedCsvDownloadHref}
                  download={table.taxonSourceFilename || undefined}
                  className={secondaryButtonClassName}
                >
                  <DownloadIcon className="h-3.5 w-3.5" aria-hidden />
                  <span>{t("Download")}</span>
                </a>
              ) : null}
              <button
                type="button"
                className={secondaryButtonClassName}
                disabled={classifyBusy || clearing}
                onClick={() => fileInputRef.current?.click()}
              >
                {t("Replace")}
              </button>
              {stagedFile && hasSavedTaxonSource ? (
                <button
                  type="button"
                  className={secondaryButtonClassName}
                  disabled={classifyBusy || clearing}
                  onClick={handleCancelReplacement}
                >
                  {t("Cancel replacement")}
                </button>
              ) : (
                <button
                  type="button"
                  className="rounded-md px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  disabled={classifyBusy || clearing}
                  onClick={() => void applyClassFile(null)}
                >
                  {t("Remove")}
                </button>
              )}
            </div>
          </div>

          {/* Collapsible Column assignments (forced open on upload) */}
          {classHeaders.length > 0 ? (
            <div className="border-t border-gray-200">
              <button
                type="button"
                aria-expanded={columnsOpen}
                onClick={() =>
                  setTaxonState((prev) => ({
                    ...prev,
                    columnsOpen: !prev.columnsOpen,
                  }))
                }
                className="flex w-full items-center justify-between gap-2 bg-gray-50/60 px-4 py-2 text-left text-xs font-medium text-gray-800 hover:bg-gray-100/70"
              >
                <span className="flex items-center gap-1.5">
                  <ChevronRightIcon
                    className={`h-3.5 w-3.5 shrink-0 text-gray-500 transition-transform ${
                      columnsOpen ? "rotate-90" : ""
                    }`}
                    aria-hidden
                  />
                  <span>{t("Column assignments")}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2 font-normal text-gray-500">
                  {joinColumn ? (
                    <span>
                      {t("Joined on {{join}} · {{assigned}} columns assigned", {
                        join: joinColumn,
                        assigned: assignedCsvColumnCount,
                      })}
                    </span>
                  ) : (
                    <span className="font-medium text-amber-700">
                      {t("Select join column")}
                    </span>
                  )}
                </span>
              </button>

              {columnsOpen && (
                <div className="space-y-3 border-t border-gray-200 px-4 py-3">
                  <div className="max-w-md space-y-1">
                    <label
                      htmlFor="organism-class-join"
                      className={labelClassName}
                    >
                      {t("Taxonomic Table join column")}
                    </label>
                    <select
                      id="organism-class-join"
                      value={form.classJoinColumn}
                      onChange={(event) =>
                        setTaxonState((prev) => ({
                          ...prev,
                          form: {
                            ...prev.form,
                            classJoinColumn: event.target.value,
                          },
                        }))
                      }
                      className={`${selectClassName} ${
                        form.classJoinColumn ? "font-mono" : ""
                      }`}
                    >
                      <option value="">
                        {t("Select the column that matches {{column}}", {
                          column: subjectColumn || t("the subject column"),
                        })}
                      </option>
                      {classHeaders.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                    <p className={helpTextClassName}>
                      {t(
                        "Required. Subject values in this Data Table are matched to this column in the Taxonomic Table."
                      )}
                    </p>
                  </div>

                  <div className="max-h-60 overflow-y-auto rounded-md border border-gray-200">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 z-10 bg-gray-50 text-gray-600">
                        <tr>
                          <th className="px-3 py-1.5 font-medium">
                            {t("Column")}
                          </th>
                          <th className="px-3 py-1.5 font-medium">
                            {t("Roles")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {classHeaders.map((column) => {
                          const assigned = rolesForColumn(form.roles, column);
                          const isJoin = column === joinColumn;
                          return (
                            <tr key={column}>
                              <td className="px-3 py-1.5 align-top font-mono text-gray-900">
                                {column}
                                {isJoin ? (
                                  <span className="ml-1.5 rounded bg-primary-50 px-1.5 py-0.5 font-sans text-[10px] font-medium uppercase tracking-wide text-primary-700">
                                    {t("join")}
                                  </span>
                                ) : null}
                              </td>
                              <td className="px-3 py-1.5">
                                <div className="flex flex-wrap gap-1">
                                  {ORGANISM_COLUMN_ROLES.map((role) => {
                                    const on = assigned.includes(role);
                                    return (
                                      <button
                                        key={role}
                                        type="button"
                                        onClick={() =>
                                          setTaxonState((prev) => ({
                                            ...prev,
                                            form: {
                                              ...prev.form,
                                              roles: toggleOrganismRole(
                                                prev.form.roles,
                                                column,
                                                role
                                              ),
                                            },
                                          }))
                                        }
                                        className={`rounded-full px-2 py-0.5 transition-colors ${
                                          on
                                            ? "bg-primary-100 text-primary-800 ring-1 ring-primary-500/40"
                                            : "bg-gray-100 text-gray-600 hover:bg-gray-200 hover:text-gray-900"
                                        }`}
                                      >
                                        {roleLabel(role, t)}
                                      </button>
                                    );
                                  })}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* Matching diagnostics inside the Taxonomic Table card */}
          {matchDiagnostics ? (
            <div className="space-y-2 border-t border-gray-200 bg-gray-50/60 px-4 py-3 text-xs">
              <div className="flex items-center gap-2 font-medium text-gray-800">
                {matchDiagnostics.missingFromTaxonTable.length === 0 ? (
                  <CheckCircledIcon
                    className="h-4 w-4 shrink-0 text-emerald-600"
                    aria-hidden
                  />
                ) : (
                  <ExclamationTriangleIcon
                    className="h-4 w-4 shrink-0 text-amber-600"
                    aria-hidden
                  />
                )}
                <span>
                  {t(
                    "{{matched}} of {{total}} Data Table codes found in the Taxonomic Table",
                    {
                      matched: formatCount(matchDiagnostics.matchedCount),
                      total: formatCount(
                        matchDiagnostics.dataTableDistinctCount
                      ),
                    }
                  )}
                </span>
              </div>

              {matchDiagnostics.missingFromTaxonTable.length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-900">
                  <button
                    type="button"
                    aria-expanded={showMissingDetails}
                    onClick={() => setShowMissingDetails((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 text-left font-medium"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChevronRightIcon
                        className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                          showMissingDetails ? "rotate-90" : ""
                        }`}
                        aria-hidden
                      />
                      <span>
                        {matchDiagnostics.missingFromTaxonTable.length === 1
                          ? t(
                              "1 code in this Data Table is missing from the Taxonomic Table ({{rows}} rows)",
                              {
                                rows: formatCount(
                                  matchDiagnostics.missingRowCount
                                ),
                              }
                            )
                          : t(
                              "{{n}} codes in this Data Table are missing from the Taxonomic Table ({{rows}} rows)",
                              {
                                n: formatCount(
                                  matchDiagnostics.missingFromTaxonTable.length
                                ),
                                rows: formatCount(
                                  matchDiagnostics.missingRowCount
                                ),
                              }
                            )}
                      </span>
                    </span>
                  </button>
                  {showMissingDetails && (
                    <div className="mt-1.5 space-y-1 pl-5 text-amber-800">
                      <p>
                        {t(
                          "These codes do not appear in column {{join}}. Map users will only be able to find them by raw code unless they resolve directly as scientific or common names.",
                          { join: joinColumn }
                        )}
                      </p>
                      <p className="font-mono text-[11px] leading-relaxed">
                        {matchDiagnostics.missingFromTaxonTable
                          .slice(0, 20)
                          .map((item) =>
                            t("{{code}} ({{rows}})", {
                              code: item.value,
                              rows: formatCount(item.occurrenceCount),
                            })
                          )
                          .join(", ")}
                        {matchDiagnostics.missingFromTaxonTable.length > 20
                          ? ` ${t("and {{more}} more", {
                              more: formatCount(
                                matchDiagnostics.missingFromTaxonTable.length -
                                  20
                              ),
                            })}`
                          : ""}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {matchDiagnostics.extraInTaxonTable.length > 0 && (
                <div className="rounded-md border border-gray-200 bg-white px-3 py-2 text-gray-700">
                  <button
                    type="button"
                    aria-expanded={showExtraDetails}
                    onClick={() => setShowExtraDetails((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 text-left font-medium text-gray-800"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChevronRightIcon
                        className={`h-3.5 w-3.5 shrink-0 text-gray-500 transition-transform ${
                          showExtraDetails ? "rotate-90" : ""
                        }`}
                        aria-hidden
                      />
                      <InfoCircledIcon
                        className="h-3.5 w-3.5 shrink-0 text-gray-400"
                        aria-hidden
                      />
                      <span>
                        {matchDiagnostics.extraInTaxonTable.length === 1
                          ? t(
                              "1 additional code in the Taxonomic Table is not used in this Data Table"
                            )
                          : t(
                              "{{n}} additional codes in the Taxonomic Table are not used in this Data Table",
                              {
                                n: formatCount(
                                  matchDiagnostics.extraInTaxonTable.length
                                ),
                              }
                            )}
                      </span>
                    </span>
                  </button>
                  {showExtraDetails && (
                    <div className="mt-1.5 space-y-1 pl-5 text-gray-600">
                      <p>
                        {t(
                          "All codes in your Taxonomic Table are classified and kept in the full catalog so you can inspect them below, while map search only returns subjects present in this Data Table."
                        )}
                      </p>
                      <p className="font-mono text-[11px] leading-relaxed text-gray-700">
                        {matchDiagnostics.extraInTaxonTable
                          .slice(0, 20)
                          .join(", ")}
                        {matchDiagnostics.extraInTaxonTable.length > 20
                          ? ` ${t("and {{more}} more", {
                              more: formatCount(
                                matchDiagnostics.extraInTaxonTable.length - 20
                              ),
                            })}`
                          : ""}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {matchDiagnostics.conflictingDuplicates.length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-900">
                  <button
                    type="button"
                    aria-expanded={showConflictDetails}
                    onClick={() => setShowConflictDetails((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 text-left font-medium"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChevronRightIcon
                        className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                          showConflictDetails ? "rotate-90" : ""
                        }`}
                        aria-hidden
                      />
                      <span>
                        {matchDiagnostics.conflictingDuplicates.length === 1
                          ? t(
                              "1 duplicate code in the Taxonomic Table has conflicting values"
                            )
                          : t(
                              "{{n}} duplicate codes in the Taxonomic Table have conflicting values",
                              {
                                n: formatCount(
                                  matchDiagnostics.conflictingDuplicates.length
                                ),
                              }
                            )}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs font-normal text-amber-800">
                      {matchDiagnostics.usedConflictingDuplicateCount === 0
                        ? t("None used in this table")
                        : t("{{n}} used in this table", {
                            n: formatCount(
                              matchDiagnostics.usedConflictingDuplicateCount
                            ),
                          })}
                    </span>
                  </button>
                  {showConflictDetails && (
                    <TaxonConflictInspector
                      matchDiagnostics={matchDiagnostics}
                      classHeaders={classHeaders}
                      classRows={classRows}
                      roles={form.roles}
                      onOpenColumnRoles={() =>
                        setTaxonState((prev) => ({
                          ...prev,
                          columnsOpen: true,
                        }))
                      }
                    />
                  )}
                </div>
              )}
            </div>
          ) : legacyUnknown &&
            legacyUnknown.taxonSourcePresent &&
            legacyUnknown.distinctCount > 0 ? (
            <div className="border-t border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900">
              <p className="font-medium">
                {legacyUnknown.distinctCount === 1
                  ? t(
                      "1 code in this Data Table is missing from the Taxonomic Table ({{rows}} rows)",
                      { rows: formatCount(legacyUnknown.rowCount) }
                    )
                  : t(
                      "{{n}} codes in this Data Table are missing from the Taxonomic Table ({{rows}} rows)",
                      {
                        n: formatCount(legacyUnknown.distinctCount),
                        rows: formatCount(legacyUnknown.rowCount),
                      }
                    )}
              </p>
              {legacyUnknown.samples.length > 0 && (
                <p className="mt-1 font-mono text-[11px] text-amber-800">
                  {legacyUnknown.samples
                    .slice(0, 10)
                    .map((sample) => sample.key)
                    .join(", ")}
                </p>
              )}
            </div>
          ) : null}
        </div>
      )}

      {classFileError ? <Callout level="error">{classFileError}</Callout> : null}

      {/* Separate Taxonomic classification step */}
      <div className="space-y-3 rounded-lg border border-gray-200 bg-gray-50/70 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h4 className="text-sm font-medium text-gray-900">
              {t("Taxonomic classification")}
            </h4>
            <p className="text-xs text-gray-600">
              {t(
                "Resolve scientific names, common names, higher taxonomy, and iNaturalist photos via WoRMS and Wikidata. Updates this draft layer's taxonomy catalog without recompiling observations."
              )}
            </p>
            {existing &&
              typeof existing.classifiedCount === "number" &&
              typeof existing.valueCount === "number" && (
                <p className="pt-0.5 text-xs font-medium text-gray-700">
                  {t(
                    "{{classified}} of {{total}} subjects in this Data Table classified",
                    {
                      classified: formatCount(existing.classifiedCount),
                      total: formatCount(existing.valueCount),
                    }
                  )}
                  {catalogCount !== null &&
                  catalogClassifiedCount !== null &&
                  catalogCount > existing.valueCount ? (
                    <span className="font-normal text-gray-500">
                      {/* eslint-disable-next-line i18next/no-literal-string */}
                      {" · "}
                      {t("{{classified}} of {{total}} in full catalog", {
                        classified: formatCount(catalogClassifiedCount),
                        total: formatCount(catalogCount),
                      })}
                    </span>
                  ) : null}
                </p>
              )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              className={primaryButtonClassName}
              disabled={classifyButtonDisabled}
              onClick={() => void handleClassifyClick()}
            >
              {classifyBusy || classifyRefreshing ? (
                <>
                  <Spinner mini color="white" />
                  <span>{t("Classifying taxa…")}</span>
                </>
              ) : (
                <span>
                  {existing && !dirty
                    ? t("Reclassify taxa")
                    : t("Classify taxa")}
                </span>
              )}
            </button>

            {hasExisting ? (
              confirmClear ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-gray-600">
                    {t("Clear taxonomy?")}
                  </span>
                  <button
                    type="button"
                    className={dangerButtonClassName}
                    disabled={clearing || classifyBusy || classifyRefreshing}
                    onClick={() => void handleClearClick()}
                  >
                    {t("Clear")}
                  </button>
                  <button
                    type="button"
                    className={secondaryButtonClassName}
                    disabled={clearing}
                    onClick={() => setConfirmClear(false)}
                  >
                    {t("Keep")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className={secondaryButtonClassName}
                  disabled={classifyBusy || classifyRefreshing || clearing}
                  onClick={() => setConfirmClear(true)}
                >
                  {t("Clear taxonomy")}
                </button>
              )
            ) : null}
          </div>
        </div>

        {/* Inline progress bar (does not lock the rest of the modal) */}
        {(classifyBusy || classifyRefreshing) && (
          <div
            className="flex items-center gap-3 rounded-md border border-primary-200 bg-white px-3 py-2.5"
            role="status"
            aria-live="polite"
          >
            <Spinner mini className="shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-gray-800">
                <span className="truncate">
                  {classifyRefreshing
                    ? t("Refreshing taxonomy catalog…")
                    : classifyProgressLabel || t("Classifying taxa…")}
                </span>
                {!classifyRefreshing && classifyProgressPercent !== null ? (
                  <span className="shrink-0 tabular-nums text-gray-500">
                    {classifyProgressPercent}%
                  </span>
                ) : null}
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-200">
                <div
                  className="h-full rounded-full bg-primary-600 transition-[width] duration-500"
                  style={{
                    width: `${
                      classifyRefreshing
                        ? 100
                        : Math.max(5, classifyProgressPercent ?? 0)
                    }%`,
                  }}
                />
              </div>
            </div>
            {canCancelClassify && !classifyRefreshing ? (
              <button
                type="button"
                className={secondaryButtonClassName}
                disabled={cancellingClassify}
                onClick={() => void onCancelClassify()}
              >
                {t("Cancel")}
              </button>
            ) : null}
          </div>
        )}

        {classifyError ? (
          <Callout level="error">{classifyError}</Callout>
        ) : null}

        {dirty && !classifyBusy && !classifyRefreshing ? (
          <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900">
            <span
              className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
              aria-hidden
            />
            <span>
              {existing
                ? t(
                    "Settings or Taxonomic Table changed since the last classification — preview below shows local matches only. Click Classify taxa to update."
                  )
                : t(
                    "Preview below shows local matches only. Click Classify taxa to resolve via WoRMS and Wikidata."
                  )}
            </span>
          </div>
        ) : null}
      </div>

      {/* Catalog preview with search, filter pills, provenance, and iNaturalist thumbnails */}
      <OrganismPreviewList
        tone="light"
        listClassName="max-h-[30rem]"
        rows={previewRows}
        loading={previewLoading}
        error={previewError}
        hasTaxonTable={hasActiveTaxonCsv}
        preferUsedDefault
        emptyLabel={
          subjectColumn
            ? t("No values in this column yet.")
            : t("Choose a subject column to preview values.")
        }
      />
    </div>
  );
}
