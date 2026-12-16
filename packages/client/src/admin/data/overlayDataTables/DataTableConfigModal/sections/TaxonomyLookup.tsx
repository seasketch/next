import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRightIcon } from "@radix-ui/react-icons";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
  ORGANISM_COLUMN_ROLES,
  ORGANISM_VALUE_KINDS,
  OrganismCatalogRow,
  OrganismColumnRole,
  OrganismRoles,
  isOrganismInfo,
  isOrganismValueKind,
  rolesForColumn,
} from "@seasketch/geostats-types";
import { Trans, useTranslation } from "react-i18next";
import Badge from "../../../../../components/Badge";
import Spinner from "../../../../../components/Spinner";
import { buildDataTableQuerySearchParams } from "../../../../../dataLayers/dataTableQueryApi";
import { withHostedAuthParams } from "../../../../../dataLayers/tilesAuth";
import { OverlayDataTableDetailsFragment } from "../../../../../generated/graphql";
import OrganismPreviewList from "../../OrganismPreviewList";
import {
  OrganismEditorFormState,
  classTableJoinColumnName,
  configFromForm,
  distinctValuesFromColumnStats,
  formStateFromOrganism,
  isOrganismPreviewPayload,
  joinOrganismCatalogRows,
  organismFormIsDirty,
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

function valueKindLabel(
  kind: OrganismEditorFormState["valueKind"],
  t: (key: string) => string
) {
  switch (kind) {
    case "code":
      return t("Codes");
    case "scientificName":
      return t("Scientific names");
    case "commonName":
      return t("Common names");
    default:
      return t("Mixed");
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

/**
 * Full taxonomic classification workflow for a v2 data table:
 * - Configure how subject values are interpreted and assign roles to source
 *   columns or an uploaded lookup CSV.
 * - Preview local joins immediately before classification.
 * - Run WoRMS + Wikidata classification with live progress updates and cancel.
 * - Browse the classified catalog with iNaturalist thumbnail previews.
 */
export default function TaxonomyLookup({
  table,
  columnStats,
  observationColumns,
  form,
  setForm,
  openRolesList,
  setOpenRolesList,
  accessToken,
  draft,
  preview,
  classifyBusy,
  classifyCompletedEpoch,
  onClassifyTaxa,
  onClearTaxonomy,
}: {
  table: OverlayDataTableDetailsFragment;
  columnStats?: DataTablesColumnStats;
  observationColumns: string[];
  form: OrganismEditorFormState;
  setForm: React.Dispatch<React.SetStateAction<OrganismEditorFormState>>;
  openRolesList: "source" | "join" | null;
  setOpenRolesList: React.Dispatch<
    React.SetStateAction<"source" | "join" | null>
  >;
  accessToken?: string | null;
  draft: DataTableV2Draft;
  preview: AuthoringCoverageSummary | null;
  classifyBusy: boolean;
  classifyCompletedEpoch: number;
  onClassifyTaxa: (args: {
    organismConfig: DataTableOrganismConfig;
    classFile: File | null;
  }) => Promise<void>;
  onClearTaxonomy: () => Promise<void>;
}) {
  const { t } = useTranslation("admin:data");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const subjectColumn = draft.subjectColumn || "";
  const existing = isOrganismInfo(table.organism) ? table.organism : null;

  const [classFile, setClassFile] = useState<File | null>(null);
  const [classHeaders, setClassHeaders] = useState<string[]>([]);
  const [classRows, setClassRows] = useState<Array<Record<string, string>>>([]);
  const [classFileError, setClassFileError] = useState<string | null>(null);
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

  // Sync subjectColumn changes into the organism form.
  const prevSubjectRef = useRef(subjectColumn);
  useEffect(() => {
    if (prevSubjectRef.current === subjectColumn) return;
    prevSubjectRef.current = subjectColumn;
    if (!subjectColumn) return;
    const valueKind = suggestValueKindForColumn(subjectColumn);
    setForm((prev) => ({
      ...prev,
      column: subjectColumn,
      valueKind,
      roles: rolesForSourceAndJoinTables(
        observationColumns,
        classHeaders,
        subjectColumn,
        valueKind,
        prev.roles
      ),
    }));
  }, [subjectColumn, observationColumns, classHeaders, setForm]);

  // Populate initial suggested roles once columnStats loads for an unconfigured table.
  const seededRolesRef = useRef(Object.keys(form.roles).length > 0);
  useEffect(() => {
    if (
      seededRolesRef.current ||
      observationColumns.length === 0 ||
      !subjectColumn
    ) {
      return;
    }
    seededRolesRef.current = true;
    setForm((prev) => ({
      ...prev,
      roles: rolesForSourceAndJoinTables(
        observationColumns,
        classHeaders,
        subjectColumn,
        prev.valueKind,
        prev.roles
      ),
    }));
  }, [observationColumns, classHeaders, subjectColumn, setForm]);

  // When classification finishes, clear the staged CSV, refresh form from the
  // newly saved organism metadata (both immediately and once the async parent
  // refetch brings back the updated revision), and reload the saved catalog.
  const lastCompletedEpochRef = useRef(classifyCompletedEpoch);
  const pendingOrganismSyncRef = useRef<{
    rev: number;
    organism: unknown;
  } | null>(null);
  const currentRev = table.derivedProductRevision ?? 0;

  useEffect(() => {
    if (classifyCompletedEpoch === lastCompletedEpochRef.current) return;
    lastCompletedEpochRef.current = classifyCompletedEpoch;
    pendingOrganismSyncRef.current = {
      rev: currentRev,
      organism: table.organism,
    };
    setClassFile(null);
    setClassHeaders([]);
    setClassRows([]);
    setClassFileError(null);
    setOpenRolesList(null);
    setPreviewEpoch((value) => value + 1);
    if (
      isOrganismInfo(table.organism) &&
      table.organism.column === subjectColumn
    ) {
      setForm(formStateFromOrganism(table.organism));
    }
  }, [
    classifyCompletedEpoch,
    currentRev,
    table.organism,
    subjectColumn,
    setForm,
    setOpenRolesList,
  ]);

  useEffect(() => {
    const pending = pendingOrganismSyncRef.current;
    if (!pending) return;
    if (currentRev === pending.rev && table.organism === pending.organism) {
      return;
    }
    pendingOrganismSyncRef.current = null;
    setPreviewEpoch((value) => value + 1);
    if (
      isOrganismInfo(table.organism) &&
      table.organism.column === subjectColumn
    ) {
      setForm(formStateFromOrganism(table.organism));
    }
  }, [currentRev, table.organism, subjectColumn, setForm]);

  const joinColumn =
    form.classJoinColumn && classHeaders.includes(form.classJoinColumn)
      ? form.classJoinColumn
      : "";
  const config = useMemo(
    () => configFromForm(form, { classHeaders }),
    [form, classHeaders]
  );
  const dirty = organismFormIsDirty(form, existing, Boolean(classFile));

  // Load saved organism-preview.json (and poll while classification runs).
  useEffect(() => {
    const previewUrl = table.organismPreviewUrl;
    if (!existing || !previewUrl) {
      setSavedRows([]);
      setSavedError(null);
      setSavedLoading(false);
      return;
    }
    if (dirty && !classifyBusy) {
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
    if (!classifyBusy) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      void load(false);
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    dirty,
    classifyBusy,
    existing,
    table.organismPreviewUrl,
    accessToken,
    t,
    previewEpoch,
  ]);

  // Load distinct values of the subject column for local pre-classification joins.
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
      setClassFile(file);
      setClassFileError(null);
      if (!file) {
        setClassHeaders([]);
        setClassRows([]);
        setOpenRolesList(null);
        setForm((prev) => ({
          ...prev,
          classJoinColumn: "",
          roles: rolesForSourceAndJoinTables(
            observationColumns,
            [],
            prev.column,
            prev.valueKind,
            prev.roles
          ),
        }));
        return;
      }
      try {
        const parsed = await readCsvRecords(file);
        if (parsed.headers.length === 0) {
          setClassHeaders([]);
          setClassRows([]);
          setClassFileError(t("Could not read column names from that CSV."));
          return;
        }
        setClassHeaders(parsed.headers);
        setClassRows(parsed.rows);
        setOpenRolesList("join");
        setForm((prev) => {
          const roles = rolesForSourceAndJoinTables(
            observationColumns,
            parsed.headers,
            prev.column,
            prev.valueKind,
            prev.roles
          );
          const classJoinColumn = parsed.headers.includes(prev.classJoinColumn)
            ? prev.classJoinColumn
            : classTableJoinColumnName(prev.column, roles, parsed.headers) ||
              "";
          return { ...prev, roles, classJoinColumn };
        });
      } catch (error) {
        setClassHeaders([]);
        setClassRows([]);
        setClassFileError(
          error instanceof Error
            ? error.message
            : t("Could not read that file.")
        );
      }
    },
    [observationColumns, setForm, setOpenRolesList, t]
  );

  const handleClassifyClick = async () => {
    if (!config || classifyBusy) return;
    setOpenRolesList(null);
    await onClassifyTaxa({ organismConfig: config, classFile });
  };

  const handleClearClick = async () => {
    setClearing(true);
    try {
      await onClearTaxonomy();
      setConfirmClear(false);
      setClassFile(null);
      setClassHeaders([]);
      setClassRows([]);
      setSavedRows([]);
      setForm(buildInitialOrganismForm(null, subjectColumn, observationColumns));
    } finally {
      setClearing(false);
    }
  };

  const joinRows = useMemo(() => {
    if (!config || distinctValues.length === 0) return [];
    return joinOrganismCatalogRows({
      values: distinctValues,
      classRows,
      config,
    });
  }, [config, distinctValues, classRows]);

  const useSaved =
    Boolean(existing && table.organismPreviewUrl) && (!dirty || classifyBusy);
  const previewRows = useSaved ? savedRows : joinRows;
  const previewLoading =
    (!useSaved && distinctLoading) || (useSaved && savedLoading && !classifyBusy);
  const previewError = useSaved ? savedError || distinctError : distinctError;

  const hasTaxonSource = Boolean(table.taxonSourceRemote);
  const hasExisting = Boolean(existing || hasTaxonSource);
  const unknown = preview?.funnel.unknownSubjects;

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-500">
        <Trans ns="admin:data">
          Taxonomic information is supplemented with data from{" "}
          <a
            href="https://www.marinespecies.org/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary-600 hover:text-primary-700 underline"
          >
            WoRMS
          </a>{" "}
          and Wikidata, and photos are displayed from{" "}
          <a
            href="https://www.inaturalist.org/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary-600 hover:text-primary-700 underline"
          >
            iNaturalist
          </a>
          .
        </Trans>
      </p>

      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-end">
          <div className="space-y-1">
            <label htmlFor="organism-value-kind" className={labelClassName}>
              {t("Treat values as")}
            </label>
            <select
              id="organism-value-kind"
              value={form.valueKind}
              onChange={(event) => {
                const valueKind = event.target.value;
                if (!isOrganismValueKind(valueKind)) return;
                setForm((prev) => ({
                  ...prev,
                  valueKind,
                  roles: rolesForSourceAndJoinTables(
                    observationColumns,
                    classHeaders,
                    prev.column,
                    valueKind,
                    prev.roles
                  ),
                }));
              }}
              className={selectClassName}
            >
              {ORGANISM_VALUE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {valueKindLabel(kind, t)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2">
            <label
              className={`inline-flex items-center gap-2 rounded-md border border-dashed border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 ${
                classifyBusy
                  ? "cursor-not-allowed"
                  : "cursor-pointer hover:border-gray-400 hover:bg-gray-50"
              }`}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (classifyBusy) return;
                const file = event.dataTransfer.files[0];
                if (file) void applyClassFile(file);
              }}
            >
              <span>
                {classFile
                  ? classFile.name
                  : hasTaxonSource
                    ? t("Replace lookup CSV…")
                    : t("Optional class / taxon CSV…")}
              </span>
              {classHeaders.length > 0 ? (
                <span className="text-xs font-normal text-gray-500">
                  {t("{{count}} columns", { count: classHeaders.length })}
                </span>
              ) : null}
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0] || null;
                  void applyClassFile(file);
                  event.target.value = "";
                }}
              />
            </label>
            {classFile ? (
              <button
                type="button"
                className="text-xs font-medium text-primary-600 hover:text-primary-700"
                onClick={() => void applyClassFile(null)}
              >
                {t("Remove file")}
              </button>
            ) : hasTaxonSource ? (
              <Badge variant="green">{t("Lookup CSV attached")}</Badge>
            ) : null}
          </div>
        </div>

        {classFileError ? (
          <Callout level="error">{classFileError}</Callout>
        ) : null}

        {classFile ? (
          <div className="max-w-md space-y-1">
            <label htmlFor="organism-class-join" className={labelClassName}>
              {t("Class table join column")}
            </label>
            <select
              id="organism-class-join"
              value={form.classJoinColumn}
              onChange={(event) =>
                setForm((prev) => ({
                  ...prev,
                  classJoinColumn: event.target.value,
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
                "Required. Subject values in this table are matched to this column in the lookup CSV."
              )}
            </p>
          </div>
        ) : !hasTaxonSource ? (
          <p className={helpTextClassName}>
            {t(
              "Leave the lookup CSV empty if this table already contains scientific names, common names, or WoRMS IDs."
            )}
          </p>
        ) : null}

        <ColumnRolesDetails
          title={t("Lookup CSV column roles")}
          columns={classHeaders}
          roles={form.roles}
          open={openRolesList === "join"}
          onOpenChange={(nextOpen) =>
            setOpenRolesList(nextOpen ? "join" : null)
          }
          badgeForColumn={(column) =>
            column === joinColumn ? t("join") : null
          }
          onToggleRole={(column, role) =>
            setForm((prev) => ({
              ...prev,
              roles: toggleOrganismRole(prev.roles, column, role),
            }))
          }
        />
      </div>

      {/* Action bar: Classify taxa + classification summary + Clear taxonomy */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-200 bg-gray-50 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={primaryButtonClassName}
            disabled={
              !config ||
              classifyBusy ||
              clearing ||
              !subjectColumn ||
              (classHeaders.length > 0 && !joinColumn)
            }
            onClick={() => void handleClassifyClick()}
          >
            {classifyBusy ? (
              <>
                <Spinner mini color="white" />
                <span>{t("Classifying taxa…")}</span>
              </>
            ) : (
              <span>{t("Classify taxa")}</span>
            )}
          </button>
          {existing &&
            typeof existing.classifiedCount === "number" &&
            typeof existing.valueCount === "number" && (
              <span className="text-sm text-gray-600">
                {t("{{classified}} of {{total}} values classified", {
                  classified: formatCount(existing.classifiedCount),
                  total: formatCount(existing.valueCount),
                })}
              </span>
            )}
          {dirty && !classifyBusy && (
            <Badge variant="warning">{t("Preview only — classify to save")}</Badge>
          )}
        </div>

        <div>
          {hasExisting ? (
            confirmClear ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-gray-600">
                  {t("Remove taxonomic info?")}
                </span>
                <button
                  type="button"
                  className={dangerButtonClassName}
                  disabled={clearing || classifyBusy}
                  onClick={() => void handleClearClick()}
                >
                  {t("Remove")}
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
                className={dangerButtonClassName}
                disabled={classifyBusy || clearing}
                onClick={() => setConfirmClear(true)}
              >
                {t("Clear taxonomy")}
              </button>
            )
          ) : null}
        </div>
      </div>

      {unknown && unknown.taxonSourcePresent && unknown.distinctCount > 0 && (
        <Callout
          level="warning"
          title={
            unknown.distinctCount === 1
              ? t("1 code in this file is not in the lookup table")
              : t("{{n}} codes in this file are not in the lookup table", {
                  n: formatCount(unknown.distinctCount),
                })
          }
        >
          <p>
            {t(
              "They account for {{rows}} rows. Map users will not be able to find these by name or group.",
              { rows: formatCount(unknown.rowCount) }
            )}
          </p>
          {unknown.samples.length > 0 && (
            <p className="mt-1">
              {t("The most common are")}{" "}
              <span className="font-mono">
                {unknown.samples
                  .slice(0, 10)
                  .map((sample) => sample.key)
                  .join(", ")}
              </span>
            </p>
          )}
        </Callout>
      )}

      {/* Catalog preview with search, confidence filters, and iNaturalist thumbnails */}
      <OrganismPreviewList
        tone="light"
        listClassName="max-h-[30rem]"
        rows={previewRows}
        loading={previewLoading}
        error={previewError}
        emptyLabel={
          subjectColumn
            ? t("No values in this column yet.")
            : t("Choose a subject column to preview values.")
        }
      />
    </div>
  );
}
