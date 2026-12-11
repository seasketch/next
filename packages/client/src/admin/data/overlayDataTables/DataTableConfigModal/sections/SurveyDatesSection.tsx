import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  TimelineResolution,
} from "@seasketch/data-tables";
import {
  DataTablesColumnStats,
  TemporalDateFormat,
  TemporalPrecision,
} from "@seasketch/geostats-types";
import { isInternalWhenColumn } from "../../../../../dataLayers/dataTableQueryApi";
import {
  allowedViewResolutionsForForm,
  applyNativeDefaults,
  DATE_FORMATS,
  DataTableTemporalFormState,
  DataTableTemporalMode,
  sourceColumnsFromForm,
  withComponentMonth,
  withComponentYear,
  withInstantColumn,
  withSpanStart,
} from "../../dataTableTemporalForm";
import Callout from "../components/Callout";
import ColumnToggle from "../components/ColumnToggle";
import ConfigSection from "../components/ConfigSection";
import OptionCard from "../components/OptionCard";
import SettingsEffect from "../components/SettingsEffect";
import {
  helpTextClassName,
  labelClassName,
  selectClassName,
} from "../components/fieldStyles";
import {
  formatCount,
  formatPeriodLabel,
  PreviewStatus,
  summarizeSurveyPeriod,
} from "../previewInsights";

export default function SurveyDatesSection({
  form,
  onFormChange,
  columnStats,
  preview,
  previewStatus,
}: {
  /** Date-column form, held by the modal so a half-finished choice survives tab switches. */
  form: DataTableTemporalFormState;
  onFormChange: (next: DataTableTemporalFormState) => void;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
  previewStatus: PreviewStatus;
}) {
  const { t, i18n } = useTranslation("admin:data");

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

  const isComplete = sourceColumnsFromForm(form) !== null;
  const allowedSteps = allowedViewResolutionsForForm(form);

  const formatLabels: Record<TemporalDateFormat, string> = {
    iso: t("Year-month-day (2021-06-14)"),
    mdy: t("Month/day/year (06/14/2021)"),
    dmy: t("Day/month/year (14/06/2021)"),
    year: t("Year only (2021)"),
  };

  const stepLabels: Record<TemporalPrecision, string> = {
    year: t("Year"),
    month: t("Month"),
    day: t("Day"),
    hour: t("Hour"),
    minute: t("Minute"),
    second: t("Second"),
  };

  const modeOptions: Array<{
    id: DataTableTemporalMode;
    title: string;
    description: string;
  }> = [
    {
      id: "instant",
      title: t("One date column"),
      description: t("A single column holds the survey date."),
    },
    {
      id: "components",
      title: t("Separate year, month, and day columns"),
      description: t(
        "The date is split across columns. Month and day are optional."
      ),
    },
    {
      id: "span",
      title: t("Start and end date columns"),
      description: t(
        "Each survey covers a period, such as an instrument deployment."
      ),
    },
    {
      id: "none",
      title: t("No dates"),
      description: t(
        "Map users get no time slider, and rows from different visits to a site are combined as if they were one visit."
      ),
    },
  ];

  const toggleStep = (step: TemporalPrecision) => {
    const selected = form.supportedViewResolutions.includes(step);
    const next = selected
      ? form.supportedViewResolutions.filter((r) => r !== step)
      : [...form.supportedViewResolutions, step];
    if (next.length === 0) return;
    onFormChange({
      ...form,
      supportedViewResolutions: next,
      defaultViewResolution: next.includes(form.defaultViewResolution)
        ? form.defaultViewResolution
        : next[0],
    });
  };

  const columnOptions = (emptyLabel: string) => (
    <>
      <option value="">{emptyLabel}</option>
      {columns.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </>
  );

  const period = preview ? summarizeSurveyPeriod(preview.timeline.periods) : null;
  const resolution = preview?.timeline.resolution;
  const unreadable = preview?.funnel.unparseableDates;

  const binsWithSurveys = (
    res: TimelineResolution,
    withSurveys: number,
    inRange: number
  ) => {
    const values = {
      withSurveys: formatCount(withSurveys),
      inRange: formatCount(inRange),
    };
    switch (res) {
      case "year":
        return t(
          "{{withSurveys}} of the {{inRange}} years in that span have at least one survey.",
          values
        );
      case "quarter":
        return t(
          "{{withSurveys}} of the {{inRange}} quarters in that span have at least one survey.",
          values
        );
      case "month":
        return t(
          "{{withSurveys}} of the {{inRange}} months in that span have at least one survey.",
          values
        );
      case "week":
        return t(
          "{{withSurveys}} of the {{inRange}} weeks in that span have at least one survey.",
          values
        );
      default:
        return t(
          "{{withSurveys}} of the {{inRange}} days in that span have at least one survey.",
          values
        );
    }
  };

  return (
    <div className="divide-y divide-gray-200">
      <ConfigSection
        title={t("When each survey happened")}
        description={t(
          "Choose the columns that record the survey date. Dates drive the time slider on the map, and rows at the same site on the same date are treated as the same visit."
        )}
      >
        <div
          role="radiogroup"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          {modeOptions.map((opt) => (
            <OptionCard
              key={opt.id}
              title={opt.title}
              description={opt.description}
              selected={form.mode === opt.id}
              onSelect={() => {
                if (form.mode === opt.id) return;
                onFormChange(applyNativeDefaults({ ...form, mode: opt.id }));
              }}
            />
          ))}
        </div>

        {form.mode === "instant" && (
          <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="dates-instant-column" className={labelClassName}>
                {t("Date column")}
              </label>
              <select
                id="dates-instant-column"
                value={form.instantColumn}
                onChange={(e) =>
                  onFormChange(
                    withInstantColumn(
                      form,
                      e.target.value,
                      attrByName.get(e.target.value)
                    )
                  )
                }
                className={selectClassName}
              >
                {columnOptions(t("Select a column…"))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="dates-instant-format" className={labelClassName}>
                {t("How dates are written")}
              </label>
              <select
                id="dates-instant-format"
                value={form.instantFormat}
                onChange={(e) =>
                  onFormChange(
                    applyNativeDefaults({
                      ...form,
                      instantFormat: e.target.value as TemporalDateFormat,
                    })
                  )
                }
                className={selectClassName}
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

        {form.mode === "components" && (
          <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="dates-year-column" className={labelClassName}>
                {t("Year column")}
              </label>
              <select
                id="dates-year-column"
                value={form.yearColumn}
                onChange={(e) =>
                  onFormChange(withComponentYear(form, e.target.value))
                }
                className={selectClassName}
              >
                {columnOptions(t("Select a column…"))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="dates-month-column" className={labelClassName}>
                {t("Month column")}
              </label>
              <select
                id="dates-month-column"
                value={form.monthColumn}
                disabled={!form.yearColumn}
                onChange={(e) =>
                  onFormChange(withComponentMonth(form, e.target.value))
                }
                className={selectClassName}
              >
                {columnOptions(t("None"))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="dates-day-column" className={labelClassName}>
                {t("Day column")}
              </label>
              <select
                id="dates-day-column"
                value={form.dayColumn}
                disabled={!form.monthColumn}
                onChange={(e) =>
                  onFormChange(
                    applyNativeDefaults({ ...form, dayColumn: e.target.value })
                  )
                }
                className={selectClassName}
              >
                {columnOptions(t("None"))}
              </select>
            </div>
          </div>
        )}

        {form.mode === "span" && (
          <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="dates-span-start" className={labelClassName}>
                {t("Start date column")}
              </label>
              <select
                id="dates-span-start"
                value={form.spanStartColumn}
                onChange={(e) =>
                  onFormChange(
                    withSpanStart(
                      form,
                      e.target.value,
                      attrByName.get(e.target.value)
                    )
                  )
                }
                className={selectClassName}
              >
                {columnOptions(t("Select a column…"))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="dates-span-end" className={labelClassName}>
                {t("End date column")}
              </label>
              <select
                id="dates-span-end"
                value={form.spanEndColumn}
                disabled={!form.spanStartColumn}
                onChange={(e) =>
                  onFormChange(
                    applyNativeDefaults({
                      ...form,
                      spanEndColumn: e.target.value,
                    })
                  )
                }
                className={selectClassName}
              >
                {columnOptions(t("Select a column…"))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="dates-span-format" className={labelClassName}>
                {t("How dates are written")}
              </label>
              <select
                id="dates-span-format"
                value={form.spanFormat}
                onChange={(e) =>
                  onFormChange(
                    applyNativeDefaults({
                      ...form,
                      spanFormat: e.target.value as TemporalDateFormat,
                    })
                  )
                }
                className={selectClassName}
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

        {form.mode !== "none" && !isComplete && (
          <Callout level="warning">
            {t(
              "Choose the date columns above. Until then the table is treated as having no dates."
            )}
          </Callout>
        )}

        {form.mode !== "none" && isComplete && (
          <SettingsEffect status={previewStatus} hasResult={Boolean(preview)}>
            {period && resolution ? (
              <>
                <p>
                  {period.first.key === period.last.key
                    ? t("All surveys fall in {{period}}.", {
                        period: formatPeriodLabel(
                          period.first,
                          resolution,
                          i18n.language
                        ),
                      })
                    : t("Surveys run from {{first}} to {{last}}.", {
                        first: formatPeriodLabel(
                          period.first,
                          resolution,
                          i18n.language
                        ),
                        last: formatPeriodLabel(
                          period.last,
                          resolution,
                          i18n.language
                        ),
                      })}{" "}
                  {period.periodsInRange > 1 &&
                    binsWithSurveys(
                      resolution,
                      period.periodsWithSurveys,
                      period.periodsInRange
                    )}
                </p>
                <p className="text-gray-500">
                  {t(
                    "If this is not the period you expect, check the columns and how dates are written."
                  )}
                </p>
              </>
            ) : previewStatus.pending ? null : (
              <p>
                {t(
                  "No survey dates could be read from these columns. Check the columns and how dates are written."
                )}
              </p>
            )}
            {unreadable && unreadable.rowCount > 0 && (
              <Callout
                level="warning"
                title={
                  unreadable.rowCount === 1
                    ? t("1 row has a date that could not be read")
                    : t("{{rows}} rows have dates that could not be read", {
                        rows: formatCount(unreadable.rowCount),
                      })
                }
              >
                <p>
                  {t(
                    "These rows cannot be placed in time, so map users will not see them when they use the time slider."
                  )}
                </p>
                {unreadable.samples.length > 0 && (
                  <p className="mt-1">
                    {t("Examples from the file include")}{" "}
                    <span className="font-mono">
                      {unreadable.samples.slice(0, 6).join(", ")}
                    </span>
                  </p>
                )}
              </Callout>
            )}
          </SettingsEffect>
        )}
      </ConfigSection>

      {form.mode !== "none" && isComplete && (
        <ConfigSection
          title={t("Time slider")}
          description={t(
            "Map users move through time one step at a time. Choose the step sizes they can pick from. Steps finer than the dates in the file are not available."
          )}
        >
          <div className="space-y-1">
            <div className={labelClassName}>{t("Steps map users can choose")}</div>
            <div className="flex flex-wrap gap-2">
              {allowedSteps.map((step) => (
                <ColumnToggle
                  key={step}
                  monospace={false}
                  label={stepLabels[step]}
                  selected={form.supportedViewResolutions.includes(step)}
                  onClick={() => toggleStep(step)}
                />
              ))}
            </div>
          </div>
          <div className="max-w-xs space-y-1">
            <label htmlFor="dates-default-step" className={labelClassName}>
              {t("Step shown first")}
            </label>
            <select
              id="dates-default-step"
              value={form.defaultViewResolution}
              onChange={(e) =>
                onFormChange({
                  ...form,
                  defaultViewResolution: e.target.value as TemporalPrecision,
                })
              }
              className={selectClassName}
            >
              {allowedSteps
                .filter((step) => form.supportedViewResolutions.includes(step))
                .map((step) => (
                  <option key={step} value={step}>
                    {stepLabels[step]}
                  </option>
                ))}
            </select>
            <p className={helpTextClassName}>
              {t("Map users can switch to any of the steps selected above.")}
            </p>
          </div>
        </ConfigSection>
      )}
    </div>
  );
}
