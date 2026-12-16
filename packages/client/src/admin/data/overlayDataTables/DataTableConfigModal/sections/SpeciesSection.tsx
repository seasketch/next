import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
} from "@seasketch/geostats-types";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../dataLayers/dataTableQueryApi";
import { OverlayDataTableDetailsFragment } from "../../../../../generated/graphql";
import {
  OrganismEditorFormState,
  observationAttributes,
  sampleValuesForColumn,
  toggleOrganismRole,
} from "../../dataTableOrganismForm";
import {
  capitalizeUnit,
  DataTableV2Draft,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
} from "../draftState";
import ConfigSection from "../components/ConfigSection";
import {
  helpTextClassName,
  labelClassName,
  selectClassName,
} from "../components/fieldStyles";
import TaxonomyLookup, {
  ColumnRolesDetails,
  buildInitialOrganismForm,
} from "./TaxonomyLookup";

export default function SpeciesSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  preview,
  table,
  accessToken,
  classifyBusy,
  classifyCompletedEpoch,
  onClassifyTaxa,
  onClearTaxonomy,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
  table: OverlayDataTableDetailsFragment;
  accessToken?: string | null;
  classifyBusy: boolean;
  classifyCompletedEpoch: number;
  onClassifyTaxa: (args: {
    organismConfig: DataTableOrganismConfig;
    classFile: File | null;
  }) => Promise<void>;
  onClearTaxonomy: () => Promise<void>;
}) {
  const { t } = useTranslation("admin:data");

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitsCap = capitalizeUnit(units);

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

  const [form, setForm] = useState<OrganismEditorFormState>(() =>
    buildInitialOrganismForm(
      draft.organism ?? table.organism,
      draft.subjectColumn || "",
      observationColumns
    )
  );
  const [openRolesList, setOpenRolesList] = useState<"source" | "join" | null>(
    null
  );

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
          "The column that says what each row counted or measured. It is usually a species code or name, but it can be any subject, such as substrate type or debris class."
        )}
      >
        <div className="max-w-sm space-y-1">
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

        {draft.subjectColumn ? (
          <ColumnRolesDetails
            title={t("Additional subject column roles")}
            columns={observationColumns}
            roles={form.roles}
            open={openRolesList === "source"}
            onOpenChange={(nextOpen) =>
              setOpenRolesList(nextOpen ? "source" : null)
            }
            badgeForColumn={(column) =>
              column === draft.subjectColumn ? t("primary") : null
            }
            onToggleRole={(column, role) =>
              setForm((prev) => ({
                ...prev,
                roles: toggleOrganismRole(prev.roles, column, role),
              }))
            }
          />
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
          title={t("Taxonomic classification")}
          description={t(
            "Match codes or names to marine species so map users can search by scientific or common name, pick a taxonomic group, and view photos. {{unitsCap}} and counts are not affected.",
            { unitsCap }
          )}
        >
          <TaxonomyLookup
            table={table}
            columnStats={columnStats}
            observationColumns={observationColumns}
            form={form}
            setForm={setForm}
            openRolesList={openRolesList}
            setOpenRolesList={setOpenRolesList}
            accessToken={accessToken}
            draft={draft}
            preview={preview}
            classifyBusy={classifyBusy}
            classifyCompletedEpoch={classifyCompletedEpoch}
            onClassifyTaxa={onClassifyTaxa}
            onClearTaxonomy={onClearTaxonomy}
          />
        </ConfigSection>
      )}
    </div>
  );
}
