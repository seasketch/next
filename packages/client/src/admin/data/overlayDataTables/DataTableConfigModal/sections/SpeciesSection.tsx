import React, { useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
  ORGANISM_VALUE_KINDS,
  isOrganismValueKind,
} from "@seasketch/geostats-types";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../dataLayers/dataTableQueryApi";
import { OverlayDataTableDetailsFragment } from "../../../../../generated/graphql";
import {
  OrganismEditorFormState,
  observationAttributes,
  rolesForSourceAndJoinTables,
  sampleValuesForColumn,
  toggleOrganismRole,
} from "../../dataTableOrganismForm";
import { DataTableV2Draft, shortSingularUnitLabel } from "../draftState";
import ConfigSection from "../components/ConfigSection";
import {
  helpTextClassName,
  labelClassName,
  selectClassName,
} from "../components/fieldStyles";
import TaxonomyLookup, {
  ColumnRolesDetails,
  TaxonTableDraftState,
} from "./TaxonomyLookup";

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

export default function SpeciesSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  preview,
  table,
  accessToken,
  taxonState,
  setTaxonState,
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
  onTaxonomyDirtyChange,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
  table: OverlayDataTableDetailsFragment;
  accessToken?: string | null;
  taxonState: TaxonTableDraftState;
  setTaxonState: React.Dispatch<React.SetStateAction<TaxonTableDraftState>>;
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
  onTaxonomyDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = useTranslation("admin:data");

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  const dateColumns = temporalSourceFilterColumns(draft.temporal);
  const allColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter((c) => !isInternalWhenColumn(c) && c !== joinColumn);
  const unassigned = (c: string) =>
    !draft.visualizationColumns.includes(c) &&
    !draft.additionalReplicateIdentifiers.includes(c) &&
    !dateColumns.includes(c);
  const speciesCandidates = allColumns.filter(
    (c) => unassigned(c) || c === draft.subjectColumn
  );

  const observationColumns = useMemo(
    () => observationAttributes(columnStats).map((attr) => attr.attribute),
    [columnStats]
  );

  const [sourceRolesOpen, setSourceRolesOpen] = useState(false);

  const sampleValues = useMemo(
    () =>
      draft.subjectColumn
        ? sampleValuesForColumn(columnStats, draft.subjectColumn, 6)
        : [],
    [columnStats, draft.subjectColumn]
  );

  return (
    <div className="divide-y divide-gray-200">
      <ConfigSection
        title={t("What was counted")}
        description={t(
          "Pick a column that identifies the subject of each row, such as a species name or substrate type."
        )}
      >
        <div className="grid max-w-2xl grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="species-column" className={labelClassName}>
              {t("Primary subject or category column")}
            </label>
            <select
              id="species-column"
              value={draft.subjectColumn || ""}
              onChange={(e) => {
                const next = e.target.value || null;
                onChange({
                  subjectColumn: next,
                  observationDetailColumns: next
                    ? draft.observationDetailColumns.filter((c) => c !== next)
                    : [],
                });
              }}
              className={`${selectClassName} ${
                draft.subjectColumn ? "font-mono" : ""
              }`}
            >
              <option value="">{t("None")}</option>
              {speciesCandidates.map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
            {sampleValues.length > 0 && (
              <p className="truncate text-xs text-gray-500">
                {t("Examples")}
                {/* eslint-disable-next-line i18next/no-literal-string */}
                {": "}
                <span className="font-mono">{sampleValues.join(", ")}</span>
              </p>
            )}
          </div>

          {draft.subjectColumn && (
            <div className="space-y-1">
              <label htmlFor="organism-value-kind" className={labelClassName}>
                {t("Treat values as")}
              </label>
              <select
                id="organism-value-kind"
                value={taxonState.form.valueKind}
                onChange={(event) => {
                  const valueKind = event.target.value;
                  if (!isOrganismValueKind(valueKind)) return;
                  setTaxonState((prev) => ({
                    ...prev,
                    form: {
                      ...prev.form,
                      valueKind,
                      roles: rolesForSourceAndJoinTables(
                        observationColumns,
                        prev.classHeaders,
                        prev.form.column,
                        valueKind,
                        prev.form.roles
                      ),
                    },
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
          )}
        </div>

        {draft.subjectColumn ? (
          <>
            <p className={helpTextClassName}>
              {t(
                "If there are secondary columns that provide additional taxonomic information, you can specify them below."
              )}
            </p>
            <ColumnRolesDetails
              title={t("Additional subject column roles")}
              columns={observationColumns}
              roles={taxonState.form.roles}
              open={sourceRolesOpen}
              onOpenChange={setSourceRolesOpen}
              badgeForColumn={(column) =>
                column === draft.subjectColumn ? t("primary") : null
              }
              onToggleRole={(column, role) =>
                setTaxonState((prev) => ({
                  ...prev,
                  form: {
                    ...prev.form,
                    roles: toggleOrganismRole(prev.form.roles, column, role),
                  },
                }))
              }
            />
          </>
        ) : (
          <p className={helpTextClassName}>
            {t(
              "With no species column, each row is taken as a measurement of its whole {{unit}}, and map users cannot choose what to display by species.",
              { unit }
            )}
          </p>
        )}
      </ConfigSection>

      {draft.subjectColumn && (
        <ConfigSection
          title={t("Taxonomic enrichment")}
          description={
            <Trans ns="admin:data">
              SeaSketch can match species names or codes to an optional
              Taxonomic Table (CSV), and also join taxonomic details from the{" "}
              <a
                href="https://www.marinespecies.org/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary-600 hover:text-primary-700 underline"
              >
                WoRMS
              </a>
              ,{" "}
              <a
                href="https://www.wikidata.org/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary-600 hover:text-primary-700 underline"
              >
                Wikidata
              </a>
              , and{" "}
              <a
                href="https://www.inaturalist.org/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary-600 hover:text-primary-700 underline"
              >
                iNaturalist
              </a>{" "}
              databases in order to enrich the interface with photographs and
              the ability to search by common or higher-order taxonomic names.
            </Trans>
          }
        >
          <TaxonomyLookup
            table={table}
            columnStats={columnStats}
            observationColumns={observationColumns}
            taxonState={taxonState}
            setTaxonState={setTaxonState}
            accessToken={accessToken}
            draft={draft}
            preview={preview}
            classifyBusy={classifyBusy}
            classifyRefreshing={classifyRefreshing}
            classifyProgressLabel={classifyProgressLabel}
            classifyProgressPercent={classifyProgressPercent}
            classifyError={classifyError}
            canCancelClassify={canCancelClassify}
            cancellingClassify={cancellingClassify}
            classifyCompletedEpoch={classifyCompletedEpoch}
            onClassifyTaxa={onClassifyTaxa}
            onCancelClassify={onCancelClassify}
            onClearTaxonomy={onClearTaxonomy}
            onDirtyChange={onTaxonomyDirtyChange}
          />
        </ConfigSection>
      )}
    </div>
  );
}
