import { summary, Summary, valueText } from "./FieldGroupListItemBase";
import {
  DATA_TABLE_TEMPORAL_FIELD_GROUP,
  isTemporalReprocess,
  temporalSettingsSnapshot,
} from "./dataTableTemporalChange";
import {
  DATA_TABLE_NODATA_FIELD_GROUP,
  isNodataReprocess,
  nodataValuesLabel,
} from "./dataTableNodataChange";
import {
  DATA_TABLE_ORGANISM_FIELD_GROUP,
  isOrganismReprocess,
  organismColumnLabel,
  organismFromSummary,
} from "./dataTableOrganismChange";

export function tocItemIdFromMeta(meta: unknown): number | undefined {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    return undefined;
  }
  const value = (meta as Record<string, unknown>).table_of_contents_item_id;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function tableNameFromSummary(s: Summary): string {
  return valueText(s.name);
}

export function tableIdFromSummary(s: Summary): number | undefined {
  const value = s.id;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function sourceCsvFilenameFromSummary(s: Summary): string | undefined {
  const name = s.source_csv_filename;
  if (typeof name === "string" && name.trim().length > 0) {
    return name;
  }
  return undefined;
}

export function parquetUrlFromSummary(s: Summary): string | undefined {
  const url = s.parquet_url;
  if (typeof url === "string" && url.length > 0) {
    return url;
  }
  return undefined;
}

export function tableVersionFromSummary(s: Summary): number | undefined {
  const version = s.version;
  if (typeof version === "number" && Number.isFinite(version)) {
    return version;
  }
  if (typeof version === "string") {
    const parsed = parseInt(version, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function tableLabel(
  s: Summary,
  fallback: string,
  options?: { includeVersion?: boolean },
): string {
  const name = tableNameFromSummary(s) || fallback;
  const version = tableVersionFromSummary(s);
  if (options?.includeVersion === false || version == null) {
    return name;
  }
  // eslint-disable-next-line i18next/no-literal-string -- version suffix formatted for display inside Trans/ChangeValue
  return `${name} (v${version})`;
}

export function tableLabelFromChangeLog(
  fromSummary: unknown,
  toSummary: unknown,
  prefer: "from" | "to",
  fallback: string,
): string {
  const from = summary(fromSummary);
  const to = summary(toSummary);
  const s = prefer === "from" ? from : to;
  return tableLabel(s, fallback);
}

export function removedVersionFromSummary(s: Summary): number | undefined {
  const removed = s.removed_version;
  if (typeof removed === "number" && Number.isFinite(removed)) {
    return removed;
  }
  if (typeof removed === "string") {
    const parsed = parseInt(removed, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function dataTableEventDescription(
  fieldGroup: string,
  fromSummary: unknown,
  toSummary: unknown,
  t: (key: string, opts?: Record<string, unknown>) => string,
  meta?: unknown,
): string {
  const from = summary(fromSummary);
  const to = summary(toSummary);
  const fallback = t("Untitled table");

  switch (fieldGroup) {
    case "DATA_TABLE_CREATED":
      return t("Uploaded {{table}}", {
        table: tableLabel(to, fallback),
      });
    case "DATA_TABLE_REPLACED": {
      const fromVersion = tableVersionFromSummary(from);
      const toVersion = tableVersionFromSummary(to);
      const name = tableNameFromSummary(to) || tableNameFromSummary(from) || fallback;
      if (fromVersion != null && toVersion != null) {
        return t("Replaced {{name}} v{{fromVersion}} → v{{toVersion}}", {
          name,
          fromVersion,
          toVersion,
        });
      }
      return t("Replaced {{table}}", { table: tableLabel(to, fallback) });
    }
    case "DATA_TABLE_RENAMED": {
      const version = tableVersionFromSummary(to);
      const fromName = tableNameFromSummary(from) || fallback;
      const toName = tableNameFromSummary(to) || fallback;
      if (version != null) {
        return t("Renamed {{fromName}} → {{toName}} (v{{version}})", {
          fromName,
          toName,
          version,
        });
      }
      return t("Renamed {{fromName}} → {{toName}}", { fromName, toName });
    }
    case "DATA_TABLE_DELETED":
      return t("Deleted {{table}}", {
        table: tableLabel(from, fallback),
      });
    case "DATA_TABLE_ROLLBACK": {
      const removedVersion = removedVersionFromSummary(from);
      const restored = tableLabel(to, fallback);
      if (removedVersion != null) {
        return t("Rolled back to {{restored}} (removed v{{removedVersion}})", {
          restored,
          removedVersion,
        });
      }
      return t("Rolled back to {{restored}}", { restored });
    }
    case DATA_TABLE_TEMPORAL_FIELD_GROUP: {
      const none = t("None");
      const present = t("present");
      const fromSnap = temporalSettingsSnapshot(from.temporal, none, present);
      const toSnap = temporalSettingsSnapshot(to.temporal, none, present);
      const name =
        tableNameFromSummary(to) || tableNameFromSummary(from) || fallback;
      const reprocessed = isTemporalReprocess(fromSummary, toSummary, meta);
      if (reprocessed) {
        return t(
          "Reprocessed {{name}} temporal settings ({{fromCoverage}} → {{toCoverage}})",
          {
            name,
            fromCoverage: fromSnap.coverageLabel,
            toCoverage: toSnap.coverageLabel,
          }
        );
      }
      if (!from.temporal && to.temporal) {
        return t("Set {{name}} temporal coverage to {{coverage}}", {
          name,
          coverage: toSnap.coverageLabel,
        });
      }
      if (from.temporal && !to.temporal) {
        return t("Cleared {{name}} temporal coverage", { name });
      }
      return t(
        "Updated {{name}} temporal settings ({{fromCoverage}} → {{toCoverage}})",
        {
          name,
          fromCoverage: fromSnap.coverageLabel,
          toCoverage: toSnap.coverageLabel,
        }
      );
    }
    case DATA_TABLE_ORGANISM_FIELD_GROUP: {
      const name =
        tableNameFromSummary(to) || tableNameFromSummary(from) || fallback;
      const none = t("None");
      const fromLabel = organismColumnLabel(from, none);
      const toLabel = organismColumnLabel(to, none);
      const counts = organismFromSummary(to);
      const classified = counts?.classifiedCount;
      const total = counts?.valueCount;
      if (isOrganismReprocess(meta)) {
        if (classified != null && total != null) {
          return t(
            "Enriched {{name}} organisms ({{fromColumn}} → {{toColumn}}, {{classified}}/{{total}} classified)",
            {
              name,
              fromColumn: fromLabel,
              toColumn: toLabel,
              classified,
              total,
            }
          );
        }
        return t(
          "Enriched {{name}} organisms ({{fromColumn}} → {{toColumn}})",
          { name, fromColumn: fromLabel, toColumn: toLabel }
        );
      }
      return t(
        "Updated {{name}} organism identity ({{fromColumn}} → {{toColumn}})",
        { name, fromColumn: fromLabel, toColumn: toLabel }
      );
    }
    case DATA_TABLE_NODATA_FIELD_GROUP: {
      const name =
        tableNameFromSummary(to) || tableNameFromSummary(from) || fallback;
      const none = t("None");
      const fromLabel = nodataValuesLabel(from, none);
      const toLabel = nodataValuesLabel(to, none);
      const reprocessed = isNodataReprocess(meta, fromSummary, toSummary);
      if (reprocessed) {
        return t(
          "Reprocessed {{name}} no-data values ({{fromValues}} → {{toValues}})",
          { name, fromValues: fromLabel, toValues: toLabel }
        );
      }
      return t(
        "Updated {{name}} no-data values ({{fromValues}} → {{toValues}})",
        { name, fromValues: fromLabel, toValues: toLabel }
      );
    }
    case "DATA_TABLE_VISUALIZATION_SETTINGS_UPDATED": {
      const name =
        tableNameFromSummary(to) || tableNameFromSummary(from) || "";
      if (name) {
        return t("Updated map display settings for {{table}}", {
          table: tableLabel(to.name ? to : from, fallback),
        });
      }
      return t("Updated map display settings");
    }
    default:
      return t("Updated data table");
  }
}
