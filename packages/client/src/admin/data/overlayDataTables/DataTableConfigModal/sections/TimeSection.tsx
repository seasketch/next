import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  DataTablesColumnStats,
  nativePrecisionFromSourceColumns,
  TemporalDateFormat,
  TemporalInfo,
  TemporalPrecision,
} from "@seasketch/geostats-types";
import { isInternalWhenColumn } from "../../../../../dataLayers/dataTableQueryApi";
import {
  allowedViewResolutionsForForm,
  applyNativeDefaults,
  configFromForm,
  DATE_FORMATS,
  DataTableTemporalFormState,
  DataTableTemporalMode,
  formStateFromTemporal,
  withComponentMonth,
  withComponentYear,
  withInstantColumn,
  withSpanStart,
} from "../../dataTableTemporalForm";
import { DataTableV2Draft } from "../draftState";

function temporalFromForm(
  form: DataTableTemporalFormState,
  existing: TemporalInfo | null
): TemporalInfo | null {
  if (form.mode === "none") return null;
  const cfg = configFromForm(form);
  if (!cfg) return null;
  const native = nativePrecisionFromSourceColumns(cfg.sourceColumns);
  return {
    version: 1,
    granularity: "row",
    coverage: existing?.coverage ?? {
      kind: "interval",
      start: "1970",
      end: "2026",
      precision: native,
    },
    nativeResolution: native,
    defaultViewResolution: cfg.defaultViewResolution ?? native,
    supportedViewResolutions: cfg.supportedViewResolutions,
    mapping: {
      type: "row",
      startColumn: "_when_start",
      endColumn: "_when_end",
      sourceColumns: cfg.sourceColumns,
    },
    authoredBy: "admin",
  };
}

export default function TimeSection({
  draft,
  onChange,
  columnStats,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  columnStats?: DataTablesColumnStats;
}) {
  const { t } = useTranslation("admin:data");

  const form = useMemo(
    () => formStateFromTemporal(draft.temporal),
    [draft.temporal]
  );

  const columns = useMemo(
    () =>
      (columnStats?.columns ?? [])
        .map((c) => c.attribute)
        .filter((c) => !isInternalWhenColumn(c)),
    [columnStats]
  );

  const attrByName = useMemo(() => {
    const map = new Map<string, DataTablesColumnStats["columns"][number]>();
    for (const col of columnStats?.columns ?? []) {
      map.set(col.attribute, col);
    }
    return map;
  }, [columnStats]);

  const updateForm = (nextForm: DataTableTemporalFormState) => {
    onChange({ temporal: temporalFromForm(nextForm, draft.temporal) });
  };

  const allowedViews = allowedViewResolutionsForForm(form);

  const formatLabels: Record<TemporalDateFormat, string> = {
    iso: t("YYYY-MM-DD (ISO)"),
    mdy: t("MM/DD/YYYY (US)"),
    dmy: t("DD/MM/YYYY"),
    year: t("Year only (YYYY)"),
  };

  const modeOptions: Array<{ id: DataTableTemporalMode; label: string }> = [
    { id: "none", label: t("No date / time column") },
    { id: "instant", label: t("Single date column") },
    { id: "components", label: t("Separate year / month / day columns") },
    { id: "span", label: t("Start & end date columns") },
  ];

  const toggleSupportedView = (res: TemporalPrecision) => {
    const exists = form.supportedViewResolutions.includes(res);
    const next = exists
      ? form.supportedViewResolutions.filter((r) => r !== res)
      : [...form.supportedViewResolutions, res];
    if (next.length === 0) return;
    updateForm({
      ...form,
      supportedViewResolutions: next,
      defaultViewResolution: next.includes(form.defaultViewResolution)
        ? form.defaultViewResolution
        : next[0],
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="text-xs font-semibold text-gray-800">
          {t("Survey date & time mapping")}
        </div>
        <p className="text-xs text-gray-500">
          {t(
            "Tell SeaSketch which column(s) record when each survey happened. Changes immediately update the timeline and Site × Time diagram in the Preview tab."
          )}
        </p>
      </div>

      {/* Mode picker */}
      <div className="grid grid-cols-2 gap-2">
        {modeOptions.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => updateForm({ ...form, mode: opt.id })}
            className={`rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors ${
              form.mode === opt.id
                ? "border-primary-500 bg-primary-50 text-primary-900"
                : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Single date column */}
      {form.mode === "instant" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-md border border-gray-200 bg-gray-50/70 p-3">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Date column")}
            </label>
            <select
              value={form.instantColumn}
              onChange={(e) =>
                updateForm(
                  withInstantColumn(
                    form,
                    e.target.value,
                    attrByName.get(e.target.value)
                  )
                )
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              <option value="">{t("Select column…")}</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Date format")}
            </label>
            <select
              value={form.instantFormat}
              onChange={(e) =>
                updateForm(
                  applyNativeDefaults({
                    ...form,
                    instantFormat: e.target.value as TemporalDateFormat,
                  })
                )
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              {DATE_FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {formatLabels[fmt]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Components */}
      {form.mode === "components" && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-md border border-gray-200 bg-gray-50/70 p-3">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Year column")}
            </label>
            <select
              value={form.yearColumn}
              onChange={(e) =>
                updateForm(withComponentYear(form, e.target.value))
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              <option value="">{t("Select column…")}</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Month column (optional)")}
            </label>
            <select
              value={form.monthColumn}
              onChange={(e) =>
                updateForm(withComponentMonth(form, e.target.value))
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              <option value="">{t("None")}</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Day column (optional)")}
            </label>
            <select
              value={form.dayColumn}
              disabled={!form.monthColumn}
              onChange={(e) =>
                updateForm(
                  applyNativeDefaults({ ...form, dayColumn: e.target.value })
                )
              }
              className="w-full rounded-md border-gray-300 text-xs disabled:opacity-50"
            >
              <option value="">{t("None")}</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Start & end span */}
      {form.mode === "span" && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-md border border-gray-200 bg-gray-50/70 p-3">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Start date column")}
            </label>
            <select
              value={form.spanStartColumn}
              onChange={(e) =>
                updateForm(
                  withSpanStart(
                    form,
                    e.target.value,
                    attrByName.get(e.target.value)
                  )
                )
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              <option value="">{t("Select column…")}</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("End date column")}
            </label>
            <select
              value={form.spanEndColumn}
              onChange={(e) =>
                updateForm(
                  applyNativeDefaults({
                    ...form,
                    spanEndColumn: e.target.value,
                  })
                )
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              <option value="">{t("Select column…")}</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {t("Date format")}
            </label>
            <select
              value={form.spanFormat}
              onChange={(e) =>
                updateForm(
                  applyNativeDefaults({
                    ...form,
                    spanFormat: e.target.value as TemporalDateFormat,
                  })
                )
              }
              className="w-full rounded-md border-gray-300 text-xs"
            >
              {DATE_FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {formatLabels[fmt]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Time slider view resolutions */}
      {form.mode !== "none" && allowedViews.length > 0 && (
        <div className="rounded-md border border-gray-200 bg-white p-3 space-y-2.5 text-xs">
          <div>
            <label className="block font-medium text-gray-700 mb-1">
              {t("Default time-slider step")}
            </label>
            <select
              value={form.defaultViewResolution}
              onChange={(e) =>
                updateForm({
                  ...form,
                  defaultViewResolution: e.target.value as TemporalPrecision,
                })
              }
              className="rounded-md border-gray-300 text-xs"
            >
              {allowedViews.map((res) => (
                <option key={res} value={res}>
                  {res.charAt(0).toUpperCase() + res.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="font-medium text-gray-700 mb-1">
              {t("Allowed time-slider steps")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {allowedViews.map((res) => {
                const active = form.supportedViewResolutions.includes(res);
                return (
                  <button
                    key={res}
                    type="button"
                    onClick={() => toggleSupportedView(res)}
                    className={`rounded border px-2 py-0.5 text-xs ${
                      active
                        ? "border-primary-500 bg-primary-50 text-primary-900 font-medium"
                        : "border-gray-200 bg-white text-gray-600"
                    }`}
                  >
                    {res.charAt(0).toUpperCase() + res.slice(1)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
